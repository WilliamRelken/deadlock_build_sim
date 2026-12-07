import js from "@eslint/js";
import tseslint from "typescript-eslint";
import solid from "eslint-plugin-solid/configs/typescript";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist/", ".ssr/", "node_modules/", ".pnpm-store/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.{ts,tsx}"],
    ...solid,
    languageOptions: { ...solid.languageOptions, globals: globals.browser },
    rules: {
      ...solid.rules,
      // Section props are static build-time content (content/site.ts), never
      // signals, so reading them in the component body or returning early on
      // a missing block is fine. Keep state in createSignal inside the component.
      "solid/reactivity": "off",
      "solid/components-return-once": "off",
    },
  },
  { files: ["scripts/**", "*.config.*"], languageOptions: { globals: globals.node } },
);
