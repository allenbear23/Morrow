import "./index.css";
import { Composition } from "remotion";
import { SmartReminderPromo } from "./SmartReminderPromo";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="SmartReminderPromo"
        component={SmartReminderPromo}
        durationInFrames={600}
        fps={30}
        width={1920}
        height={1080}
      />
    </>
  );
};
