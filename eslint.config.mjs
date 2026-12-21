// ESLint flat config. NOTE: eslint is not yet in devDependencies (no install
// was run for this change); add it with `pnpm add -Dw eslint` and then
// `pnpm lint` works. Core rules only, so no plugins are required; TypeScript
// syntax is handled by tsc typechecking, not by this config.
export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "apps/api/src/plugins/aiNetwork.mjs", // bundled plugin artifact
      "packages/utils/api-client-react/src/generated/**",
      "packages/utils/api-zod/src/generated/**",
    ],
  },
  {
    files: ["**/*.{js,mjs}"],
    languageOptions: { ecmaVersion: 2022, sourceType: "module" },
    rules: {
      "no-undef": "off", // Node globals; tsc covers TS files
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "no-constant-condition": "warn",
      "no-dupe-keys": "error",
      "no-unreachable": "warn",
    },
  },
];
