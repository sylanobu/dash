module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
    // Reanimated 4 のワークレット変換は最後に置く
    plugins: ['react-native-worklets/plugin'],
  };
};
