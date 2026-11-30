import { translateSql, configureDatabase } from '../server/db.js'

configureDatabase({ schema: 'adele_private' })

const sql1 = "SELECT * FROM loan_products WHERE name = ? AND status = 'active' ORDER BY id LIMIT 1"
console.log('SQL1:', translateSql(sql1, false))

const sql2 = `SELECT * FROM loan_products
     WHERE status = 'active' AND min_amount <= ?
       AND (max_amount = 0 OR max_amount >= ?)
     ORDER BY min_amount DESC LIMIT 1`
console.log('SQL2:', translateSql(sql2, false))
