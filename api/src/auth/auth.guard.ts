import {
  type CanActivate, createParamDecorator, type ExecutionContext, ForbiddenException, Inject, Injectable, SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Role } from '../db/schema.js';
import { atLeast, AuthService, type Person } from './auth.service.js';

export const SESSION_COOKIE = 'countersign_session';
const NEEDS = 'needsRole';
const OPEN = 'open';

/** Without this, any signed-in person may call the route. */
export const Needs = (role: Role) => SetMetadata(NEEDS, role);
/** For sign-in and for the MCP endpoint, which has its own token check. */
export const Open = () => SetMetadata(OPEN, true);

type WithPerson = Request & { person?: Person };

export const CurrentPerson = createParamDecorator(
  (_: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<WithPerson>().person);

/** Applied to every route: people only. An agent token is never accepted here. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector, @Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(OPEN, targets)) return true;
    const request = context.switchToHttp().getRequest<WithPerson>();
    const token: unknown = request.cookies?.[SESSION_COOKIE];
    const person = typeof token === 'string' ? await this.auth.fromSession(token) : null;
    if (!person) throw new UnauthorizedException('Please sign in.');
    const needed = this.reflector.getAllAndOverride<Role | undefined>(NEEDS, targets);
    if (needed && !atLeast(person.role, needed)) throw new ForbiddenException('Your role does not allow this.');
    request.person = person;
    return true;
  }
}
