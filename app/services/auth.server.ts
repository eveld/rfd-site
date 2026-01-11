/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright Oxide Computer Company
 */

import {
  RfdMagicLinkStrategy,
  RfdOAuthStrategy,
  type ExpiringUser,
  type RfdVerifyCallback,
} from '@oxide/remix-auth-rfd'
import type { RfdPermission } from '@oxide/rfd.ts/client'
import { decode } from 'jsonwebtoken'
import { redirect } from 'react-router'
import { Authenticator } from 'remix-auth'
import { Strategy } from 'remix-auth/strategy'

import { isTruthy } from '~/utils/isTruthy'

import { returnToCookie } from './cookies.server'
import { client, fetchRemoteGroups, handleApiResponse } from './rfd.remote.server'
import { sessionStorage } from './session.server'

export type User = {
  id: string
  email?: string
  displayName?: string
  token: string
  permissions: RfdPermission[]
  groups: string[]
  // Store credentials for local dev auto-refresh
  _localAuth?: {
    email: string
    externalId: string
  }
} & ExpiringUser

const auth = new Authenticator<User>(sessionStorage)

const fetchUser = async (accessToken: string) => {
  // We are decoding the token here without verifying. This is safe to do as we are not relying
  // on it for anything user facing. The only value we are interested in is the expiration. If
  // an externally controlled token were to be provided (ignoring the fact that it would fail on
  // calls to rfd), the only effect it could have is to change to session expiration. This
  // is not an issue as the actual expiration check occurs on the rfd server
  const decodedToken = decode(accessToken, { complete: true, json: true })

  try {
    const rfd = client(accessToken)
    const apiUser = handleApiResponse(await rfd.methods.getSelf({}))
    const groups = handleApiResponse(await await rfd.methods.getGroups({}))

    const emails = [...new Set(apiUser.providers.flatMap((provider) => provider.emails))]
    const email = emails[0]
    const displayNames = [
      ...new Set(apiUser.providers.flatMap((provider) => provider.displayNames)),
    ]
    const displayName = displayNames[0]

    if (typeof decodedToken?.payload === 'string') {
      throw new Error('Invalid token payload')
    }

    const expiresAt = new Date((decodedToken?.payload.exp ?? 0) * 1000)

    const user: User = {
      id: apiUser.info.id,
      email,
      displayName,
      token: accessToken,
      permissions: apiUser.info.permissions,
      groups: apiUser.info.groups
        .map((groupId) => {
          return groups.find((group) => group.id === groupId)?.name
        })
        .filter(isTruthy),
      expiresAt,
    }

    return user
  } catch (err) {
    console.error('Failed to generate user', err)
    throw err
  }
}

const verify: RfdVerifyCallback<User> = async ({ tokens }) => {
  const accessToken = tokens.accessToken()
  return fetchUser(accessToken)
}

const googleOAuth = new RfdOAuthStrategy(
  {
    host: process.env.RFD_API || '',
    clientId: process.env.RFD_API_CLIENT_ID || '',
    clientSecret: process.env.RFD_API_CLIENT_SECRET || '',
    redirectURI: process.env.RFD_API_GOOGLE_CALLBACK_URL || '',
    remoteProvider: 'google',
    scopes: ['group:info:r', 'rfd:content:r', 'rfd:discussion:r', 'search', 'user:info:r'],
  },
  verify,
)
auth.use(googleOAuth)

const githubOAuth = new RfdOAuthStrategy(
  {
    host: process.env.RFD_API || '',
    clientId: process.env.RFD_API_CLIENT_ID || '',
    clientSecret: process.env.RFD_API_CLIENT_SECRET || '',
    redirectURI: process.env.RFD_API_GITHUB_CALLBACK_URL || '',
    remoteProvider: 'github',
    scopes: ['group:info:r', 'rfd:content:r', 'rfd:discussion:r', 'search', 'user:info:r'],
  },
  verify,
)
auth.use(githubOAuth)

const magicLink = new RfdMagicLinkStrategy(
  {
    storage: sessionStorage,
    host: process.env.RFD_API || '',
    clientSecret: process.env.RFD_API_MLINK_SECRET || '',
    pendingPath: '/login?email=sent',
    returnPath: '/auth/magic/callback',
    channel: 'login',
    linkExpirationTime: 60 * 10, // 10 minutes (in seconds)
    scope: ['group:info:r', 'rfd:content:r', 'rfd:discussion:r', 'search', 'user:info:r'],
  },
  async ({ token }) => {
    return fetchUser(token)
  },
)
auth.use(magicLink)

// Local development strategy using POST /login/local endpoint
class RfdLocalStrategy extends Strategy<User, { email: string; external_id: string }> {
  name = 'rfd-local'

  async authenticate(request: Request): Promise<User> {
    const form = await request.formData()
    const email = form.get('email') as string
    const external_id = form.get('external_id') as string

    if (!email || !external_id) {
      throw new Error('Email and external_id are required')
    }

    const response = await fetch(`${process.env.RFD_API}/login/local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, external_id }),
    })

    if (!response.ok) {
      throw new Error(`Login failed: ${response.statusText}`)
    }

    const data = await response.json()
    const accessToken = data.access_token

    if (!accessToken) {
      throw new Error('No access token returned')
    }

    const user = await fetchUser(accessToken)

    // Store credentials for auto-refresh in local dev mode
    user._localAuth = { email, externalId: external_id }

    return user
  }
}

const localAuth = new RfdLocalStrategy()
auth.use(localAuth)

export async function getUserFromSession(request: Request): Promise<User | null> {
  const session = await sessionStorage.getSession(request.headers.get('Cookie'))
  const user = session.get('user')
  return user
}

export async function authenticate(
  request: Request,
): Promise<{ user: User | null; commitSession: boolean }> {
  const session = await sessionStorage.getSession(request.headers.get('Cookie'))
  const user = session.get('user')

  if (!user) return { user: null, commitSession: false }

  // Check if token has expired or will expire soon
  if (user.expiresAt) {
    const now = new Date()
    const expiresAt = new Date(user.expiresAt)
    const fiveMinutesFromNow = new Date(now.getTime() + 5 * 60 * 1000)

    // If token expired or expiring soon, try to refresh it
    if (now >= expiresAt || fiveMinutesFromNow >= expiresAt) {
      // For local dev mode, we can auto-refresh using stored credentials
      if (user._localAuth) {
        console.log('Token expired/expiring, auto-refreshing...')
        const newUser = await refreshLocalToken(user._localAuth)
        if (newUser) {
          // Preserve local auth credentials for future refreshes
          newUser._localAuth = user._localAuth

          // Update session with new token
          session.set('user', newUser)

          return { user: newUser, commitSession: true }
        }
      }

      // If refresh failed or not in local mode, logout
      console.log('Token expired and refresh failed, logging out')
      await logout(request, '/login')
      return { user: null, commitSession: false }
    }
  }

  return { user, commitSession: false }
}

// Helper for routes that just need the user
export async function getAuthenticatedUser(request: Request): Promise<User | null> {
  const { user } = await authenticate(request)
  return user
}

// Refresh token for local dev mode using stored credentials
async function refreshLocalToken(localAuth: { email: string; externalId: string }): Promise<User | null> {
  try {
    const response = await fetch(`${process.env.RFD_API}/login/local`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: localAuth.email,
        external_id: localAuth.externalId,
      }),
    })

    if (response.ok) {
      const data = await response.json()
      const newUser = await fetchUser(data.access_token)
      return newUser
    }
  } catch (err) {
    console.error('Failed to refresh token:', err)
  }

  return null
}

export async function logout(request: Request, redirectTo: string) {
  const session = await sessionStorage.getSession(request.headers.get('Cookie'))
  session.unset('user')
  throw redirect(redirectTo, {
    headers: { 'Set-Cookie': await sessionStorage.commitSession(session) },
  })
}

async function handleAuthenticationCallback(provider: string, request: Request) {
  const session = await sessionStorage.getSession(request.headers.get('cookie'))
  let user

  try {
    user = await auth.authenticate(provider, request)
    session.set('user', user)
  } catch (err) {
    console.error('Failed to authenticate', err)
    throw redirect('/login')
  }

  const cookie = request.headers.get('Cookie')
  const returnTo: string | null = await returnToCookie.parse(cookie)

  throw redirect(returnTo ? sanitizeRedirect(returnTo) : '/', {
    headers: {
      'Set-Cookie': await sessionStorage.commitSession(session, {
        expires: user.expiresAt,
      }),
    },
  })
}

export { auth, handleAuthenticationCallback, sessionStorage }

const RFD_PATH = /^\/rfd\/[0-9]{1,4}\??.*$/

function sanitizeRedirect(path: string): string {
  const decoded = decodeURIComponent(path)

  // Allow direct links to RFDs
  if (RFD_PATH.test(decoded)) {
    return decoded
  }

  // Allow url params for the index
  if (decoded.startsWith('?')) {
    const params = new URLSearchParams(decoded)
    return `/?${params.toString()}`
  }

  // If all else fails return to the index
  return '/'
}

export async function getUserPermissions(user: User): Promise<RfdPermission[]> {
  const groups = (await fetchRemoteGroups(user)).filter((group) =>
    user.groups.includes(group.name),
  )
  const allPermissions = user.permissions.concat(
    groups.flatMap((group) => group.permissions),
  )
  return allPermissions
}
