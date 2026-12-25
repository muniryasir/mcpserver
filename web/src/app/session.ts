import { HttpClient, HttpErrorResponse, httpResource, type HttpInterceptorFn } from '@angular/common/http';
import { computed, inject, Service, signal } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { catchError, firstValueFrom, throwError } from 'rxjs';
import { atLeast, type Person, type Proposal, type Role } from './types';

/** Who is signed in, and what waits for a decision. */
@Service()
export class Session {
  private readonly http = inject(HttpClient);
  readonly person = signal<Person | null>(null);
  readonly waiting = httpResource<Proposal[]>(() => (this.person() && !this.person()!.mustChangePassword ? '/api/proposals?status=PENDING' : undefined));
  readonly waitingCount = computed(() => (this.waiting.hasValue() ? this.waiting.value().length : 0));
  private restored = false;

  constructor() {
    setInterval(() => { if (this.person() && !document.hidden) this.waiting.reload(); }, 10_000);
  }

  can(needed: Role) {
    const person = this.person();
    return !!person && atLeast(person.role, needed);
  }

  async restore() {
    if (!this.restored) {
      this.person.set(await firstValueFrom(this.http.get<Person>('/api/session')).catch(() => null));
      this.restored = true;
    }
    return this.person();
  }

  async signIn(email: string, password: string) {
    this.person.set(await firstValueFrom(this.http.post<Person>('/api/session', { email, password })));
    this.restored = true;
  }

  async signOut() {
    await firstValueFrom(this.http.post('/api/session/end', {}));
    this.person.set(null);
  }

  async changePassword(current: string, next: string) {
    await firstValueFrom(this.http.post('/api/session/password', { current, next }));
    this.person.update((person) => person && { ...person, mustChangePassword: false });
  }
}

export const signedIn: CanActivateFn = async (_, state) => {
  const session = inject(Session);
  const router = inject(Router);
  const person = await session.restore();
  if (!person) return router.createUrlTree(['/sign-in'], { queryParams: { next: state.url } });
  return person.mustChangePassword && state.url !== '/password' ? router.createUrlTree(['/password']) : true;
};

export const needs = (role: Role): CanActivateFn => () => inject(Session).can(role) || inject(Router).createUrlTree(['/']);

/** A session that has ended leads back to the sign-in page, wherever it is noticed. */
export const sessionEnded: HttpInterceptorFn = (request, next) => {
  const session = inject(Session);
  const router = inject(Router);
  // Says whom this page shows, so that nothing happens in the name of somebody who signed in from another tab.
  const person = session.person();
  const named = person ? request.clone({ setHeaders: { 'X-Person': String(person.id) } }) : request;
  return next(named).pipe(catchError((error: HttpErrorResponse) => {
    if (error.status === 412) location.assign('/');
    if (error.status === 401 && session.person()) {
      session.person.set(null);
      void router.navigate(['/sign-in'], { queryParams: { next: router.url } });
    }
    return throwError(() => error);
  }));
};
