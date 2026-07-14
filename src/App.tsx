import { VoxtralProvider } from "./components/VoxtralProvider";
import { RunningPage } from "./components/RunningPage";

const App = () => (
  <VoxtralProvider>
    <RunningPage />
  </VoxtralProvider>
);

export default App;
