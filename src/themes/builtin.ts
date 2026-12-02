/** Шесть тем из HTML-прототипа. Значения — точные hex из макета. */
export type ThemeColors = {
	bg: string;
	fg: string;
	muted: string;
	dim: string;
	thinking: string;
	userBg: string;
	rule: string;
	accent: string;
	success: string;
	inlineCode: string;
	codeBlock: string;
	warn: string;
	modeEdit: string;
	modePlan: string;
	surface: string;
};

export type Theme = { name: string; colors: ThemeColors };

export const REQUIRED_COLORS: readonly (keyof ThemeColors)[] = [
	"bg", "fg", "muted", "dim", "thinking", "userBg", "rule",
	"accent", "success", "inlineCode", "codeBlock", "warn", "modeEdit", "modePlan", "surface",
];

export const BUILTIN_THEMES: Record<string, Theme> = {
	"claude-dark": {
		name: "Claude Dark",
		colors: {
			bg: "#111111", fg: "#fafbf8", muted: "#8b8b87", dim: "#5c5c58", thinking: "#9898a6",
			userBg: "#3e3e3e", rule: "#343432", accent: "#e07557", success: "#5cdb7a",
			inlineCode: "#717bac", codeBlock: "#d5b1ad", warn: "#ce7f87",
			modeEdit: "#7aa2f7", modePlan: "#5cdb7a", surface: "#171718",
		},
	},
	"tokyo-night": {
		name: "Tokyo Night",
		colors: {
			bg: "#1a1b26", fg: "#c0caf5", muted: "#787c99", dim: "#565f89", thinking: "#9aa5ce",
			userBg: "#292e42", rule: "#2f3549", accent: "#7aa2f7", success: "#9ece6a",
			inlineCode: "#7dcfff", codeBlock: "#ff9e64", warn: "#f7768e",
			modeEdit: "#bb9af7", modePlan: "#9ece6a", surface: "#212333",
		},
	},
	catppuccin: {
		name: "Catppuccin Mocha",
		colors: {
			bg: "#1e1e2e", fg: "#cdd6f4", muted: "#9399b2", dim: "#6c7086", thinking: "#a6adc8",
			userBg: "#313244", rule: "#45475a", accent: "#fab387", success: "#a6e3a1",
			inlineCode: "#89b4fa", codeBlock: "#f5c2e7", warn: "#f38ba8",
			modeEdit: "#cba6f7", modePlan: "#a6e3a1", surface: "#252536",
		},
	},
	gruvbox: {
		name: "Gruvbox Dark",
		colors: {
			bg: "#1d2021", fg: "#ebdbb2", muted: "#a89984", dim: "#7c6f64", thinking: "#bdae93",
			userBg: "#32302f", rule: "#3c3836", accent: "#fe8019", success: "#b8bb26",
			inlineCode: "#83a598", codeBlock: "#fabd2f", warn: "#fb4934",
			modeEdit: "#d3869b", modePlan: "#b8bb26", surface: "#252423",
		},
	},
	nord: {
		name: "Nord",
		colors: {
			bg: "#2e3440", fg: "#eceff4", muted: "#9aa5ba", dim: "#616e88", thinking: "#b0bacb",
			userBg: "#3b4252", rule: "#434c5e", accent: "#d08770", success: "#a3be8c",
			inlineCode: "#88c0d0", codeBlock: "#ebcb8b", warn: "#bf616a",
			modeEdit: "#81a1c1", modePlan: "#a3be8c", surface: "#353c4a",
		},
	},
	"paper-light": {
		name: "Paper Light",
		colors: {
			bg: "#f7f6f2", fg: "#1f1f1c", muted: "#6e6c64", dim: "#9c998f", thinking: "#5c5a52",
			userBg: "#e7e4dc", rule: "#dad6cc", accent: "#c85a32", success: "#1f883d",
			inlineCode: "#364fc7", codeBlock: "#8f3d2e", warn: "#cf222e",
			modeEdit: "#0969da", modePlan: "#1f883d", surface: "#eeece5",
		},
	},
};

export const DEFAULT_THEME = "claude-dark";
