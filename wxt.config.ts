import { defineConfig } from 'wxt';

export default defineConfig({
  vite: () => ({
    define: {
      'import.meta.env.OPENROUTER_API_KEY': JSON.stringify(
        process.env.OPENROUTER_API_KEY ?? process.env.WXT_OPENROUTER_API_KEY ?? '',
      ),
    },
  }),
  manifest: {
    name: 'Browser AI',
    description: 'Simple AI chat sidebar',
    action: {
      default_title: 'Browser AI',
    },
    permissions: ['activeTab', 'scripting', 'sidePanel', 'storage', 'tabs'],
    host_permissions: ['<all_urls>', 'https://openrouter.ai/*'],
  },
});
