import { useLocalSearchParams } from "expo-router";
import { AppText as Text } from "../../components/app-text";
import { ContentCard } from "../../components/content-card";
import { DeviceDeploymentEditor } from "../../components/device-deployment-editor";
import { ScreenShell } from "../../components/screen-shell";

export default function DeviceDeploymentSettingsScreen() {
  const { hubId, canEdit } = useLocalSearchParams<{
    hubId?: string;
    canEdit?: string;
  }>();

  return (
    <ScreenShell title="Edit Deployment" showBack showNoDeviceNotice={false}>
      {hubId ? (
        <DeviceDeploymentEditor
          key={hubId}
          hubId={hubId}
          canEdit={canEdit === "true"}
        />
      ) : (
        <ContentCard eyebrow="Deployment settings">
          <Text>The device was not specified. Return to Device and try again.</Text>
        </ContentCard>
      )}
    </ScreenShell>
  );
}
