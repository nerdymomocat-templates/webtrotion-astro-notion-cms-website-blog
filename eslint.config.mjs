import typescriptParser from "@typescript-eslint/parser";
import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import prettierPlugin from "eslint-plugin-prettier";
import astroPlugin from "eslint-plugin-astro";

export default [
	{
		// Ignored directories and files
		ignores: ["dist", "node_modules", ".github", "tmp", ".changeset"],
	},
	// Recommended configurations and global settings for JS and TS
	js.configs.recommended,
	{
		files: ["**/*.js", "**/*.ts", "**/*.astro"], // Default file types
		languageOptions: {
			parser: typescriptParser,
			ecmaVersion: 2022,
			sourceType: "module",
			globals: {
				URL: "readonly",
				process: "readonly",
				console: "readonly",
				fetch: "readonly",
			},
		},
		plugins: {
			"@typescript-eslint": tsPlugin,
			prettier: prettierPlugin,
		},
		rules: {
			...js.configs.recommended.rules,
			...tsPlugin.configs.recommended.rules,
			...prettierPlugin.configs.recommended.rules,
			"@typescript-eslint/no-var-requires": "warn",
			"@typescript-eslint/no-unused-vars": [
				"warn",
				{ varsIgnorePattern: "Props", ignoreRestSiblings: true },
			],
			indent: "off",
		},
	},
	...astroPlugin.configs.recommended,
	{
		files: ["**/*.astro"], // Specific configuration for Astro files
		rules: {
			"prettier/prettier": "off",
		},
	},
];
