const { app } = require("electron");

import("./desktop.js").catch((error) => {
  console.error(error);
  app.exit(1);
});
