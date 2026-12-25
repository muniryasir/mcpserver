import {
  type CanActivate, createParamDecorator, type ExecutionContext, ForbiddenException, HttpException, Inject, Injectable,
  SetMetadata, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { config } from '../config.js';
import type { Role } from '../db/schema.js';
import { AuthService, type Person } from './auth.service.js';
import { atLeast } from './roles.js';

export const SESSION_COOKIE = 'countersign_session';
const NEEDS = 'needsRole';
const OPEN = 'open';
const FIRST = 'beforePasswordChange';

/** Without this, any signed-in person may call the route. */
export const Needs = (role: Role) => SetMetadata(NEEDS, role);
/** For sign-in and for the MCP endpoint, which has its own token check. */
export const Open = () => SetMetadata(OPEN, true);
/** Also works while the person still has the password an admin chose. */
export const BeforePasswordChange = () => SetMetadata(FIRST, true);

type WithPerson = Request & { person?: Person };

export const CurrentPerson = createParamDecorator(
  (_: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<WithPerson>().person);

/** Browsers always say which site a write comes from. Other programs send no origin. */
export function fromAllowedSite({ headers }: Request): boolean {
  const { origin } = headers;
  if (!origin || config.allowedOrigins.includes(origin)) return true;
  return URL.canParse(origin) && new URL(origin).host === headers.host;
}

/** Applied to every route: people only. An agent token is never accepted here. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector, @Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    const request = context.switchToHttp().getRequest<WithPerson>();
    if (request.method !== 'GET' && !fromAllowedSite(request)) throw new ForbiddenException('This site may not do that.');
    if (this.reflector.getAllAndOverride<boolean>(OPEN, targets)) return true;

    const token: unknown = request.cookies?.[SESSION_COOKIE];
    const person = typeof token === 'string' ? await this.auth.fromSession(token) : null;
    if (!person) throw new UnauthorizedException('Please sign in.');
    // The page says whom it shows. If somebody else signed in from another tab, nothing may happen in their name.
    const shown = request.headers['x-person'];
    if (shown !== undefined && shown !== String(person.id)) {
      throw new HttpException('Somebody else has signed in in this browser. Reload the page.', 412);
    }
    if (person.mustChangePassword && !this.reflector.getAllAndOverride<boolean>(FIRST, targets)) {
      throw new ForbiddenException('Choose your own password first.');
    }
    const needed = this.reflector.getAllAndOverride<Role | undefined>(NEEDS, targets);
    if (needed && !atLeast(person.role, needed)) throw new ForbiddenException('Your role does not allow this.');
    request.person = person;
    return true;
  }
}
