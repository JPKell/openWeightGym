/**
 * The address the page was opened at. The shell's navigation is read for it once; a page that changes its
 * own address (Text chat, between conversations) keeps the same shell query by naming this path.
 */
export const SHELL_PATH = location.pathname;
