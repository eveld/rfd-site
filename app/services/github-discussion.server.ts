/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Copyright Oxide Computer Company
 */

import { createAppAuth } from '@octokit/auth-app'
import type { GetResponseTypeFromEndpointMethod } from '@octokit/types'
import { Octokit } from 'octokit'

import { any } from '~/utils/permission'

import { getUserPermissions, type User } from './auth.server'

function getOctokitClient() {
  if (process.env.GITHUB_API_KEY) {
    return new Octokit({
      auth: process.env.GITHUB_API_KEY,
    })
  } else if (
    process.env.GITHUB_APP_ID &&
    process.env.GITHUB_INSTALLATION_ID &&
    process.env.GITHUB_PRIVATE_KEY
  ) {
    return new Octokit({
      authStrategy: createAppAuth,
      auth: {
        appId: process.env.GITHUB_APP_ID,
        privateKey: process.env.GITHUB_PRIVATE_KEY,
        installationId: process.env.GITHUB_INSTALLATION_ID,
      },
    })
  } else {
    return null
  }
}

export type ListReviewsResponseType = GetResponseTypeFromEndpointMethod<
  Octokit['rest']['pulls']['listReviews']
>

export type ListReviewsCommentsResponseType = GetResponseTypeFromEndpointMethod<
  Octokit['rest']['pulls']['listReviewComments']
>

export type ListIssueCommentsResponseType = GetResponseTypeFromEndpointMethod<
  Octokit['rest']['issues']['listComments']
>

export type ListReviewsType = ListReviewsResponseType['data']

export type ReviewType = ListReviewsType[number]

export type ListReviewsCommentsType = ListReviewsCommentsResponseType['data']

export type ReviewCommentsType = ListReviewsCommentsType[number]

export type ListIssueCommentsType = ListIssueCommentsResponseType['data']

export type IssueCommentType = ListIssueCommentsType[number]

/** Includes auth check: non-internal users can't see discussion */
export async function fetchDiscussion(
  rfd: number,
  pullNumber: number,
  user: User | null,
): Promise<{
  reviews: ListReviewsType
  comments: ListReviewsCommentsType
  prComments: ListIssueCommentsType
  pullNumber: number
} | null> {
  const octokit = getOctokitClient()

  if (!octokit) return null
  if (!user) return null
  const userPermissions = await getUserPermissions(user)
  if (!any(userPermissions, [{ GetDiscussion: rfd }, 'GetDiscussionsAll'])) return null

  const owner = process.env.GITHUB_OWNER || 'oxidecomputer'
  const repo = process.env.GITHUB_REPO || 'rfd'

  try {
    const reviews: ListReviewsResponseType = await octokit.rest.pulls.listReviews({
      owner,
      repo,
      pull_number: pullNumber,
      per_page: 100,
    })

    if (reviews.status !== 200) {
      console.error('Error fetching reviews from GitHub')
      return null
    }

    // Paginate review comments
    // This is _sloooowwww_
    // To be resolved by moving to our own mirror / CIO
    let comments: ListReviewsCommentsType = []
    try {
      comments = await octokit.paginate(octokit.rest.pulls.listReviewComments, {
        owner,
        repo,
        pull_number: pullNumber,
        per_page: 100,
      })
    } catch (err) {
      console.error('Error fetching review comments from GitHub:', err)
      // Continue without review comments
    }

    let prComments: ListIssueCommentsType = []
    try {
      prComments = await octokit.paginate(octokit.rest.issues.listComments, {
        owner,
        repo,
        issue_number: pullNumber,
        per_page: 100,
      })
    } catch (err) {
      console.error('Error fetching PR comments from GitHub:', err)
      // Continue without PR comments
    }

    return { reviews: reviews.data, comments: comments, prComments, pullNumber }
  } catch (err: any) {
    // Handle 404 (PR doesn't exist) gracefully - common in local dev with different repos
    if (err.status === 404) {
      console.log(`Pull request #${pullNumber} not found in ${owner}/${repo}`)
      return null
    }
    console.error('Error fetching discussion from GitHub:', err)
    return null
  }
}
