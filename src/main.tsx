import "./index.css";
import { render } from "@solidjs/web";
import { AppShell, Router } from "./router";

const root = document.getElementById("root");
if (root) {
  render(
    () => (
      <Router>
        {(props) => <AppShell {...props} />}
      </Router>
    ),
    root
  );
}
