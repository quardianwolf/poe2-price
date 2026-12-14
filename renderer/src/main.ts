import { createApp, watch } from "vue";
import App from "./web/App.vue";
import * as I18n from "./web/i18n";
import * as Data from "./assets/data";
import { initConfig, AppConfig } from "./web/Config";
import { Host } from "./web/background/IPC";
import { useDataUpdate } from "./web/background/DataUpdater";
(async function () {
  await initConfig();
  const i18nPlugin = await I18n.init(AppConfig().language);
  // Re-install game data downloaded in an earlier session before the first load.
  const dataUpdate = useDataUpdate();
  try {
    await dataUpdate.restore();
  } catch {
    /* start with the bundled data */
  }
  await Data.init(AppConfig().language);
  await Host.init();

  // Pull newer game data from the configured repo when a patch lands
  // (on by default; Settings → General → Game data updates).
  dataUpdate.maybeAutoUpdate();

  watch(
    () => AppConfig().language,
    async () => {
      await Data.loadForLang(AppConfig().language);
      await I18n.loadLang(AppConfig().language);
      // Fetch updated data for the new language too, if we run updated data.
      dataUpdate.maybeAutoUpdate();
    },
  );

  const app = createApp(App);
  app.use(i18nPlugin);
  app.mount("#app");
  if (import.meta.env.DEV) {
    app.config.performance = true;
    console.error("DEV MODE");
  }
})();
