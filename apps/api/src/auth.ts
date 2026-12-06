import { createParamDecorator, Inject, Injectable } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { createClient } from '@supabase/supabase-js';
import { id } from './contracts.js';
import { ApiError } from './errors.js';

export const AUTH_CLIENT = Symbol('AUTH_CLIENT');
export type AuthClient = Pick<ReturnType<typeof createClient>['auth'], 'getUser'>;
export type Identity = { id: string; email: string; fullName: string | null };
type AuthRequest = { headers: { authorization?: string }; identity?: Identity };

export function makeAuthClient(url: string, publicKey: string): AuthClient {
  return createClient(url, publicKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: (input, init) => {
        const timeout = AbortSignal.timeout(10_000);
        const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
        return fetch(input, { ...init, signal });
      },
    },
  }).auth;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(AUTH_CLIENT) private readonly auth: AuthClient) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const token = /^Bearer ([\w.-]{1,8192})$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in to continue.');

    let result: Awaited<ReturnType<AuthClient['getUser']>>;
    try {
      result = await this.auth.getUser(token);
    } catch {
      throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Authentication is temporarily unavailable.');
    }
    if (result.error && (!result.error.status || result.error.status === 429 || result.error.status >= 500)) {
      throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Authentication is temporarily unavailable.');
    }
    const user = result.data.user;
    if (!user?.email || !user.email_confirmed_at || !id.safeParse(user.id).success) {
      throw new ApiError(401, 'INVALID_SESSION', 'Sign in with a verified email to continue.');
    }
    const fullName: unknown = user.user_metadata.full_name;
    request.identity = { id: user.id, email: user.email, fullName: typeof fullName === 'string' ? fullName.trim().slice(0, 120) || null : null };
    return true;
  }
}

export const CurrentIdentity = createParamDecorator((_: unknown, context: ExecutionContext): Identity => {
  const { identity } = context.switchToHttp().getRequest<AuthRequest>();
  if (!identity) throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
  return identity;
});
