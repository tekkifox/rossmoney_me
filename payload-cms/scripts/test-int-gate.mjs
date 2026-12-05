// Decides whether the integration suite can run. Kept separate from the runner
// so `tests/int/test-int-skip.int.spec.ts` can pin the skip without a database.

export const URI_VARIABLES = ['MONGODB_URI', 'DATABASE_URL', 'DEV_MONGO_URI']

/**
 * @param {Record<string, string | undefined>} [env]
 */
export function hasMongoUri(env = process.env) {
  return URI_VARIABLES.some((name) => Boolean(env[name]?.trim()))
}

/**
 * @param {Record<string, string | undefined>} [env]
 */
export function integrationTestSkipMessage(env = process.env) {
  if (hasMongoUri(env)) {
    return null
  }

  return [
    '[test:int] SKIPPING the integration suite: MONGODB_URI is not set (nor DATABASE_URL or DEV_MONGO_URI),',
    'so the suite was not run. This is a missing environment, not a passing run.',
  ].join(' ')
}
