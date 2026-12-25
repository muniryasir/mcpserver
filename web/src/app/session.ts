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
  readonly waiting = httpResource<Proposal[]>(() => (this.person() ? '/api/proposals?status=PENDING' : undefined));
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
}

export const signedIn: CanActivateFn = async (_, state) => {
  const session = inject(Session);
  const router = inject(Router);
  return (await session.restore()) ? true : router.createUrlTree(['/sign-in'], { queryParams: { next: state.url } });
};

export const needs = (role: Role): CanActivateFn => () => inject(Session).can(role) || inject(Router).createUrlTree(['/']);

/** A session that has ended leads back to the sign-in page, wherever it is noticed. */
export const sessionEnded: HttpInterceptorFn = (request, next) => {
  const session = inject(Session);
  const router = inject(Router);
  return next(request).pipe(catchError((error: HttpErrorResponse) => {
    if (error.status === 401 && session.person()) {
      session.person.set(null);
      void router.navigate(['/sign-in'], { queryParams: { next: router.url } });
    }
    return throwError(() => error);
  }));
};
