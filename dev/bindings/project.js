import {start} from "./start.js";
import {connect} from "./wire.js";
import {Codebase} from "./codebase.js";

export function projectApp(mount) {
  let review = location.hash.startsWith("#review=") ? location.hash : null;
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  return start(async (root, {codebase, project, home, surfaceView, conversationView}, sdk) => {
    const wire = await connect(sdk.codebase, "codebase", codebase.url, codebase.token);
    const client = new Codebase(wire, codebase.sub, project);
    try {
      await client.open();
      const page = mount(root, client, {review, home, surfaceView, conversationView});
      review = null;
      return {unmount() {
        page.unmount();
        return client.close();
      }};
    } catch (error) {
      await client.close();
      throw error;
    }
  });
}
