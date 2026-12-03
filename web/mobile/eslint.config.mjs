/**
 * ESLint config for @agenta/mobile.
 *
 * Mirrors web/packages/eslint.config.mjs (flat config: tseslint + import
 * order + prettier, strict no-explicit-any) and adds the mobile hard bans:
 * no antd, no @ant-design/*, no Lexical, no @agenta/annotation-ui (antd; use
 * @agenta/annotation).
 * See web/mobile/AGENTS.md.
 */
import eslint from "@eslint/js"
import importPlugin from "eslint-plugin-import"
import eslintPluginPrettier from "eslint-plugin-prettier/recommended"
import reactHooks from "eslint-plugin-react-hooks"
import tseslint from "typescript-eslint"

import {i18nGuardConfigs} from "../packages/eslint-i18n-guard.mjs"

const includePrettierRule = process.env.DISABLE_PRETTIER !== "true"

const config = [
    eslint.configs.recommended,
    ...tseslint.configs.recommended,
    ...tseslint.configs.stylistic,
    {
        plugins: {
            import: importPlugin,
            "react-hooks": reactHooks,
        },
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    paths: [
                        {
                            name: "@phosphor-icons/react",
                            importNames: [
                                "DotsThree",
                                "DotsThreeIcon",
                                "DotsThreeVertical",
                                "DotsThreeVerticalIcon",
                            ],
                            message:
                                "Use DotsIcon or DotsVerticalIcon from '@agenta/ui/icons' (ICON-01 exception: bold, 16px).",
                        },
                    ],
                    patterns: [
                        {
                            group: ["antd", "antd/*"],
                            message:
                                "antd is banned in web/mobile. Use shadcn/ui components (src/components/ui) instead.",
                        },
                        {
                            group: ["@ant-design/*"],
                            message:
                                "@ant-design/* is banned in web/mobile. Use the shadcn kit in @agenta/ui/ui and @phosphor-icons/react instead.",
                        },
                        {
                            group: ["lexical", "lexical/*", "@lexical/*"],
                            message:
                                "Lexical is banned in web/mobile. Use the shared composer input from @agenta/editor/rich-chat-input.",
                        },
                        {
                            group: ["@agenta/annotation-ui", "@agenta/annotation-ui/*"],
                            message:
                                "@agenta/annotation-ui is built on antd and is banned in web/mobile. Import the annotation state and helpers from @agenta/annotation.",
                        },
                    ],
                },
            ],
            // `no-restricted-imports` does not see `import(...)`, which `next/dynamic` uses.
            "no-restricted-syntax": [
                "error",
                {
                    selector: "ImportExpression > Literal[value=/^@agenta\\/annotation-ui(\\/|$)/]",
                    message:
                        "@agenta/annotation-ui is built on antd and is banned in web/mobile. Import the annotation state and helpers from @agenta/annotation.",
                },
            ],
            "react-hooks/rules-of-hooks": "error",
            "react-hooks/exhaustive-deps": "warn",
            "@typescript-eslint/no-explicit-any": "error",
            "@typescript-eslint/no-empty-object-type": "off",
            "@typescript-eslint/ban-ts-comment": "off",
            "@typescript-eslint/no-unused-vars": [
                "error",
                {
                    vars: "all",
                    args: "none",
                    caughtErrors: "none",
                    ignoreRestSiblings: true,
                    destructuredArrayIgnorePattern: "none",
                    varsIgnorePattern: "^_|^_.*",
                },
            ],
            "import/order": [
                "error",
                {
                    alphabetize: {
                        order: "asc",
                        caseInsensitive: true,
                    },
                    "newlines-between": "always",
                    groups: ["builtin", "external", "internal", "parent", "sibling", "index"],
                    pathGroupsExcludedImportTypes: ["react"],
                    pathGroups: [
                        {
                            pattern: "react",
                            group: "builtin",
                            position: "before",
                        },
                        {
                            pattern: "@/**",
                            group: "internal",
                        },
                    ],
                },
            ],
            ...(includePrettierRule
                ? {
                      "prettier/prettier": [
                          "error",
                          {
                              printWidth: 100,
                              tabWidth: 4,
                              useTabs: false,
                              semi: false,
                              bracketSpacing: false,
                          },
                      ],
                  }
                : {}),
        },
    },
    {
        files: ["tests/**/*.{js,jsx,ts,tsx}"],
        rules: {
            "@typescript-eslint/no-empty-function": "off",
        },
    },
    ...(includePrettierRule ? [eslintPluginPrettier] : []),
    ...i18nGuardConfigs(process.cwd()),
    {
        ignores: [".next/**", "node_modules/**", "next-env.d.ts"],
    },
]

export default config
