/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'widget',
  name: 'DashWidget',
  displayName: 'Muse Dash',
  icon: '../../assets/icon.png',
  deploymentTarget: '18.0',
  entitlements: {
    'com.apple.security.application-groups':
      config.ios?.entitlements?.['com.apple.security.application-groups'] ?? [],
  },
  colors: {
    accent: '#3B5BFF',
  },
});
