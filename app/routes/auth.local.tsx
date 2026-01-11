/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright Oxide Computer Company
 */

import { redirect, type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import { auth, sessionStorage } from '~/services/auth.server'

export const loader = async () => {
  // Return null - this route doesn't need to load data
  return null
}

export default function AuthLocal() {
  // This component should never render since the action always redirects
  return null
}

export async function action({ request }: ActionFunctionArgs) {
  const session = await sessionStorage.getSession(request.headers.get('cookie'))

  try {
    const user = await auth.authenticate('rfd-local', request)
    session.set('user', user)

    throw redirect('/', {
      headers: {
        'Set-Cookie': await sessionStorage.commitSession(session, {
          expires: user.expiresAt,
        }),
      },
    })
  } catch (err) {
    // If it's already a Response (like a redirect), re-throw it
    if (err instanceof Response) {
      throw err
    }
    console.error('Failed to authenticate', err)
    throw redirect('/login')
  }
}
