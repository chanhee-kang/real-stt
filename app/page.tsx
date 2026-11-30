import { HomeScreen } from "@/components/home-screen";
import { readPublicConfig } from "@/lib/server/config";

export default function Page() {
  const config = readPublicConfig();
  return (
    <HomeScreen
      elevenlabsConfigured={config.elevenlabsConfigured}
      anthropicConfigured={config.anthropicConfigured}
    />
  );
}
