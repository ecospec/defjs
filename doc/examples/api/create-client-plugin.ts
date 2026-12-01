// #region example
import { createClient, withEndpoint } from "@ecospec/defjs";
import { createClientPlugin } from "@ecospec/defjs-vue";
import { createApp } from "vue";

const client = createClient(withEndpoint("https://api.example.com"));
const app = createApp(App);
app.use(createClientPlugin(client));
// #endregion
