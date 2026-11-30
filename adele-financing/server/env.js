import dotenv from 'dotenv'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// In Cloudflare Workers runtime, environment variables are provided via Worker env bindings.
// fileURLToPath(import.meta.url) throws TypeError in Cloudflare Workers because import.meta.url is undefined.
// Only load local .env in Node.js when a valid file URL is present or process.cwd() is available.
if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')) {
  try {
    dotenv.config({ path: join(dirname(fileURLToPath(import.meta.url)), '.env') })
  } catch {
    // Non-fatal if filesystem is restricted
  }
} else if (typeof process !== 'undefined' && typeof process.cwd === 'function' && typeof navigator === 'undefined') {
  try {
    dotenv.config()
  } catch {
    // Non-fatal
  }
}
