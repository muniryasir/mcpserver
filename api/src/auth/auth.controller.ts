import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Parse } from '../common/parse.js';
import { config } from '../config.js';
import { CurrentPerson, Open, SESSION_COOKIE } from './auth.guard.js';
import { AuthService, type Person } from './auth.service.js';

const SignIn = z.object({ email: z.string().max(200), password: z.string().min(1).max(200) });
const cookie = { httpOnly: true, sameSite: 'strict', secure: config.secureCookies, path: '/' } as const;

@Controller('api/session')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Open() @Post() @HttpCode(200)
  async signIn(
    @Body(new Parse(SignIn)) body: z.infer<typeof SignIn>, @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { token, person } = await this.auth.signIn(body.email, body.password, request.ip ?? '');
    response.cookie(SESSION_COOKIE, token, { ...cookie, maxAge: config.sessionHours * 3_600_000 });
    return person;
  }

  @Get()
  current(@CurrentPerson() person: Person) {
    return person;
  }

  @Post('end') @HttpCode(204)
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.auth.signOut(request.cookies[SESSION_COOKIE]);
    response.clearCookie(SESSION_COOKIE, cookie);
  }
}
