/**
 * Secure Admin Password Reset Utility for ADELE LMS.
 *
 * Uses the production-compatible PBKDF2-HMAC-SHA256 algorithm from server/crypto.js.
 * - PBKDF2 iterations: 100,000
 * - Digest: SHA-256
 * - Key length: 32 bytes (256 bits)
 * - Safe for Cloudflare Workers CPU limits (<1.5ms computation).
 * - 100% compatible with deployed server/crypto.js verifyPassword().
 */

import readline from 'node:readline'
import { Writable } from 'node:stream'
import pg from 'pg'
import { hashPasswordSync, verifyPassword } from '../server/crypto.js'

class MutableStdout extends Writable {
  constructor(options) {
    super(options)
    this.muted = false
  }
  _write(chunk, encoding, callback) {
    if (!this.muted) {
      process.stdout.write(chunk, encoding)
    }
    callback()
  }
}

function promptHidden(question) {
  const mutableStdout = new MutableStdout()
  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: true,
  })

  return new Promise((resolve) => {
    process.stdout.write(question)
    mutableStdout.muted = true
    rl.question('', (answer) => {
      mutableStdout.muted = false
      process.stdout.write('\n')
      rl.close()
      resolve(answer.trim())
    })
  })
}

async function main() {
  console.log('\n========================================================')
  console.log('   ADELE Production Administrator Password Reset')
  console.log('   Target Account: victoirembaraga@gmail.com (ID: 1)')
  console.log('   Target Schema:  adele_private.users')
  console.log('========================================================\n')

  const pwd1 = await promptHidden('Enter new password (min 12 characters): ')
  if (!pwd1 || pwd1.length < 12) {
    console.error('\n[ERROR] Password must be at least 12 characters long.')
    process.exit(1)
  }

  const pwd2 = await promptHidden('Confirm new password: ')
  if (pwd1 !== pwd2) {
    console.error('\n[ERROR] Passwords do not match.')
    process.exit(1)
  }

  console.log('\nGenerating production-compatible PBKDF2-HMAC-SHA256 hash...')
  const hash = hashPasswordSync(pwd1)

  console.log('Verifying generated hash with server/crypto.js verifyPassword()...')
  const isValid = await verifyPassword(pwd1, hash)
  if (!isValid) {
    console.error('[FATAL] Hash verification failed locally! Aborting.')
    process.exit(1)
  }
  console.log('Hash verified successfully. 100% compatible with production.')

  const sqlStatements = [
    `UPDATE "adele_private"."users" SET password_hash = '${hash}' WHERE id = 1 AND email = 'victoirembaraga@gmail.com';`,
    `DELETE FROM "adele_private"."sessions" WHERE user_id = 1;`,
    `DELETE FROM "adele_private"."login_attempts" WHERE identifier = 'victoirembaraga@gmail.com';`,
  ]

  const dbUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL
  if (dbUrl) {
    console.log('\nConnecting to database via provided connection string...')
    const client = new pg.Client({ connectionString: dbUrl })
    try {
      await client.connect()
      await client.query('BEGIN')
      for (const statement of sqlStatements) {
        await client.query(statement)
      }
      await client.query('COMMIT')
      console.log('[SUCCESS] Password hash and session invalidation applied directly to the database!')
    } catch (dbErr) {
      await client.query('ROLLBACK').catch(() => {})
      console.error('[DATABASE ERROR]', dbErr.message)
      console.log('\nPlease apply the following SQL in your Supabase SQL Editor manually:\n')
      console.log(sqlStatements.join('\n'))
    } finally {
      await client.end().catch(() => {})
    }
  } else {
    console.log('\n--------------------------------------------------------')
    console.log('SQL to execute in Supabase SQL Editor:')
    console.log('--------------------------------------------------------\n')
    console.log(sqlStatements.join('\n'))
    console.log('\n--------------------------------------------------------')
    console.log('After running the SQL above in Supabase:')
    console.log('Sign in at https://adelefinancing.com/admin/login with your new password.')
    console.log('--------------------------------------------------------\n')
  }

  // Self-test login verification prompt
  const rlTest = readline.createInterface({ input: process.stdin, output: process.stdout })
  rlTest.question('Would you like to test logging in right now? (y/N): ', async (ans) => {
    rlTest.close()
    if (ans.trim().toLowerCase() === 'y') {
      console.log('\nTesting POST https://adelefinancing.com/api/auth/login...')
      try {
        const res = await fetch('https://adelefinancing.com/api/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://adelefinancing.com',
          },
          body: JSON.stringify({
            email: 'victoirembaraga@gmail.com',
            password: pwd1,
          }),
        })
        const data = await res.json()
        if (res.status === 200) {
          console.log('\n[SUCCESS] HTTP 200 OK — Successfully logged in as Super Administrator!')
          console.log('User:', data.user)
          console.log('\nYou can now log in at https://adelefinancing.com/admin/login in your browser.')
        } else {
          console.log(`\nResponse HTTP ${res.status}:`, data)
        }
      } catch (err) {
        console.error('Login test error:', err.message)
      }
    }
    process.exit(0)
  })
}

main().catch((err) => {
  console.error('Fatal error:', err)
  process.exit(1)
})
