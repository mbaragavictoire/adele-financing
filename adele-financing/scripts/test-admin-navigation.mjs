import assert from 'node:assert/strict'
import { createServer } from 'vite'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

// Render the real sidebar with an isolated staff identity; no API or database calls.
const server = await createServer({
  server: { middlewareMode: true },
  ssr: { external: ['react', 'react-dom', 'react-router-dom'] },
  plugins: [{
    name: 'navigation-test-auth',
    enforce: 'pre',
    load(id) {
      if (id.replaceAll('\\', '/').endsWith('/src/admin/AuthContext.jsx')) {
        return 'export const useAuth = () => ({ user: globalThis.__navigationTestUser, logout() {} })'
      }
    },
  }],
})

try {
  const { default: AdminLayout } = await server.ssrLoadModule('/src/admin/AdminLayout.jsx')
  const { I18nProvider } = await server.ssrLoadModule('/src/i18n/index.jsx')
  const { ADMIN_PERMISSIONS, navItemsFor, canAccess } = await server.ssrLoadModule('/src/admin/api.js')
  const { default: messages } = await server.ssrLoadModule('/src/i18n/messages/admin.js')
  const hidden = ['/admin/loans', '/admin/repayments']
  const permissionsBefore = JSON.stringify(ADMIN_PERMISSIONS)

  for (const role of Object.keys(ADMIN_PERMISSIONS)) {
    for (const language of ['en', 'rw', 'fr']) {
      globalThis.__navigationTestUser = { role, full_name: 'Navigation Test' }
      globalThis.localStorage = { getItem: () => language }
      const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
        React.createElement(I18nProvider, null, React.createElement(AdminLayout))))
      const sidebar = html.match(/<nav class="admin-nav">([\s\S]*?)<\/nav>/)?.[1]
      assert.ok(sidebar, 'Shared mobile/desktop sidebar is rendered')
      for (const path of hidden) assert.ok(!sidebar.includes(`href="${path}"`))
      const expected = navItemsFor(role).filter(item => !hidden.includes(item.to))
      assert.equal((sidebar.match(/href=/g) || []).length, expected.length)
      for (const item of expected) {
        assert.ok(sidebar.includes(`href="${item.to}"`), `${item.to} remains available`)
        const label = renderToStaticMarkup(React.createElement('span', null, messages[language][item.labelKey])).slice(6, -7)
        assert.ok(sidebar.includes(label), `${item.labelKey} is translated`)
      }
      for (const path of ADMIN_PERMISSIONS[role]) assert.ok(canAccess(role, path))
      assert.ok(html.includes('admin-mobile-toggle'), 'Mobile menu retains shared sidebar')
      console.log(`PASS: ${role} / ${language}: sidebar links, translations and route access`)
    }
  }
  assert.equal(JSON.stringify(ADMIN_PERMISSIONS), permissionsBefore)
  console.log('PASS: all 12 role/language combinations; permissions unchanged')
} finally {
  delete globalThis.__navigationTestUser
  delete globalThis.localStorage
  await server.close()
}
