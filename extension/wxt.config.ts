import { readFile } from 'node:fs/promises';
import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  vite: () => ({
    plugins: [
      {
        name: 'application-review-markup',
        async transformIndexHtml(html) {
          if (!html.includes('<!-- application-review -->')) return html;
          const markup = await readFile(
            new URL('./src/shared/application-review.html', import.meta.url),
            'utf8'
          );
          return html.replace('<!-- application-review -->', () => markup);
        },
      },
    ],
  }),
  manifestVersion: 3,
  zip: {
    artifactTemplate: '{{name}}-{{browser}}{{modeSuffix}}.zip',
    sourcesTemplate: '{{name}}-sources{{modeSuffix}}.zip',
  },
  hooks: {
    'build:manifestGenerated': (wxt, manifest) => {
      if (wxt.config.browser === 'firefox' && manifest.sidebar_action) {
        manifest.sidebar_action.open_at_install = false;
      }
    },
  },
  manifest: (env) => ({
    name: 'JobFoundry',
    description: 'Capture job postings in your browser and push them to your JobFoundry server.',
    // NOTE: version is intentionally omitted so WXT inherits it dynamically
    // from extension/package.json (same pattern as ai-chat-exporter). On
    // extension release tags CI stamps package.json from the tag (ext-vX.Y.Z) before
    // building, so AMO/Chrome/Edge always see a fresh monotonic version.
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_title: 'JobFoundry',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
        128: 'icons/icon-128.png',
      },
    },
    ...(env.browser === 'firefox'
      ? {
          sidebar_action: {
            default_panel: 'sidepanel.html',
            default_title: 'JobFoundry Sidebar',
            open_at_install: false,
            default_icon: {
              16: 'icons/icon-16.png',
              32: 'icons/icon-32.png',
              48: 'icons/icon-48.png',
            },
          },
        }
      : {}),
    permissions: [
      'storage',
      'alarms',
      'activeTab',
      'scripting',
      'tabs',
      ...(env.browser === 'firefox' ? [] : ['sidePanel']),
    ],
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Alt+Shift+J',
          mac: 'Alt+Shift+J',
        },
        description: 'Open JobFoundry popup',
      },
      ...(env.browser === 'firefox'
        ? {
            _execute_sidebar_action: {
              suggested_key: {
                default: 'Alt+Shift+S',
                mac: 'Alt+Shift+S',
              },
              description: 'Open Side Panel',
            },
          }
        : {
            'open-side-panel': {
              suggested_key: {
                default: 'Alt+Shift+S',
                mac: 'Alt+Shift+S',
              },
              description: 'Open Side Panel',
            },
          }),
      'capture-active-tab': {
        suggested_key: {
          default: 'Alt+Shift+C',
          mac: 'Alt+Shift+C',
        },
        description: 'Capture current page job posting',
      },
      'search-boards-now': {
        suggested_key: {
          default: 'Alt+Shift+F',
          mac: 'Alt+Shift+F',
        },
        description: 'Search job boards now',
      },
      'scan-now': {
        description: 'Scan portals now',
      },
    },
    host_permissions: ['<all_urls>'],
    options_ui: {
      page: 'options.html',
      open_in_tab: true,
    },
    browser_specific_settings: {
      gecko: {
        id: 'jobfoundry@covai.org',
        strict_min_version: '140.0',
        data_collection_permissions: {
          required: ['none'],
        },
      },
      gecko_android: {
        strict_min_version: '142.0',
      },
    },
  }),
});
