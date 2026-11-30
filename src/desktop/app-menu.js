import { recoverSourceWindow, SIGN_IN_HELP_LABEL, signInHelpItems } from "./login-health.js";

// macOS shows one menu bar for the whole app. It keeps the standard menus, which also give
// text fields their Cmd+C and Cmd+V shortcuts, and adds the sign-in help that Windows shows
// in each site window's own menu bar.
export function macMenuTemplate(getFocusedWindow) {
  return [
    { role: "appMenu" },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: SIGN_IN_HELP_LABEL,
      submenu: signInHelpItems((directSignIn) =>
        recoverSourceWindow(getFocusedWindow(), { directSignIn }),
      ),
    },
    { role: "windowMenu" },
  ];
}
