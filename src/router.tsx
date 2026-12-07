import { onSettled } from "solid-js";
import { createRouter, hashHistory } from "@solidjs/router";
import type { RouteSectionProps } from "@solidjs/router";
import { createGameController, GameContext } from "./state/gameStore";
import { HomePage } from "./pages/HomePage";
import { NewRunPage } from "./pages/NewRunPage";
import { CityPage } from "./pages/CityPage";
import { ResultPage } from "./pages/ResultPage";

export const Router = createRouter({
  history: hashHistory(),
  routes: [
    { path: "/", component: HomePage },
    { path: "/new", component: NewRunPage },
    { path: "/run", component: CityPage },
    { path: "/result", component: ResultPage },
    { path: "*404", component: HomePage }
  ]
});

export function AppShell(props: RouteSectionProps) {
  const controller = createGameController();

  onSettled(() => {
    void controller.bootstrap();
  });

  return (
    <GameContext value={controller}>
      <div class="min-h-screen bg-slate-950 text-slate-100">{props.children}</div>
    </GameContext>
  );
}
