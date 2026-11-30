import { translateSql, configureDatabase } from '../server/db.js'
configureDatabase({ schema: 'adele_private' })

// Named param test - @name params become $1 $2 etc
const result = translateSql(`SELECT * FROM customers WHERE customer_id LIKE @search OR full_name LIKE @search`, true)
console.log('Named param text:', result.text)
console.log('Names:', result.names)
// Should have ILIKE and $1 params
