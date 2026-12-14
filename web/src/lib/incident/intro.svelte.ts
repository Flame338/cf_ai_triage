import { tick } from "svelte";

const KEY = "triage:intro-hidden";
export const INTRO_TRIGGER_ID = "intro-trigger";

class Intro {
	open = $state(false);

	load() {
		this.open = localStorage.getItem(KEY) !== "1";
	}

	async toggle() {
		this.open = !this.open;
		localStorage.setItem(KEY, this.open ? "0" : "1");
		if (!this.open) {
			await tick();
			document.getElementById(INTRO_TRIGGER_ID)?.focus();
		}
	}
}

export const intro = new Intro();
