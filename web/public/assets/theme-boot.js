// themeBootScript("weight-room") from @jpkell/ui: the saved theme before anything paints. The shell then
// reconciles it with the account's choice from the Jinja pages (web/src/shell/theme.ts).
try{var c=JSON.parse(localStorage.getItem("suite-theme:weight-room")||"null"),e=document.documentElement;e.dataset.app="weight-room";if(c){e.dataset.theme=c.theme;e.dataset.density=c.density;if(c.mode!=="system")e.dataset.mode=c.mode}}catch(_){}
