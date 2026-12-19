// Supply local font faces to Next's font loader during browser tests.
module.exports = new Proxy({}, {
  get(_, url) {
    const family = new URL(url).searchParams.get("family").split(":")[0];
    const localFont = family === "JetBrains Mono" ? "Courier New" : "Arial";
    return `@font-face { font-family: '${family}'; font-style: normal; font-weight: 100 900; src: local('${localFont}'); }`;
  },
});
