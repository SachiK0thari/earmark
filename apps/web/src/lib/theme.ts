export const THEME_KEY = "earmark-theme";

/* Runs in <head> before first paint: a saved choice wins, otherwise follow the system. */
export const themeScript = `try{var t=localStorage.getItem("${THEME_KEY}");if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}`;
