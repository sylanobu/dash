/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'widget',
  name: 'DashWidget',
  displayName: 'しずく',
  icon: '../../assets/icon.png',
  deploymentTarget: '18.0',
  entitlements: {
    // 本体と同じ App Group を必ず宣言する（config 側が空でも落とさない）
    'com.apple.security.application-groups':
      config.ios?.entitlements?.['com.apple.security.application-groups'] ?? [
        'group.work.shirakatahidenobu.musedash',
      ],
  },
  colors: {
    accent: '#3B5BFF',
  },
});
