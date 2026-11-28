import { NextRequest, NextResponse } from 'next/server';
import { getCurrentIdentity, identityApi } from '@/lib/current-identity';
import { contextCookie } from '@/lib/contexts';
import { handleContextAction } from '@/lib/context-action';
import { origin, seal, secureCookie } from '@/lib/oidc';

export async function POST(request: NextRequest) {
  return handleContextAction(request, origin(), { getIdentity: getCurrentIdentity, api: identityApi,
    select: async (personId, organizationId) => {
      const response = NextResponse.redirect(new URL('/contexts?notice=selected', origin()), 303);
      response.headers.set('cache-control', 'private, no-store, max-age=0');
      response.headers.set('x-content-type-options', 'nosniff');
      response.cookies.set(contextCookie(), await seal({ personId, organizationId }, 3600),
        { httpOnly: true, secure: secureCookie(), sameSite: 'lax', path: '/', maxAge: 3600 });
      return response;
    } });
}
