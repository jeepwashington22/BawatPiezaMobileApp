import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { AppText as Text } from "./app-text";
import { ContentCard } from "./content-card";
import { RoomPreview } from "./home-dashboard/room-preview";
import {
  FLOOR_ORDER,
  ROOM_KIND_ORDER,
  ROOM_LABEL,
  SITE_SPECS_STORAGE_KEY,
  resolveSite,
  siteKey,
  type RoomKind,
  type SiteSpec,
} from "./home-dashboard/room-kind";
import { CHANNEL_PRIORITIES, type ChannelPriority } from "../lib/device-priority";
import { scale } from "./glass-ui";
import { fonts, useTheme } from "../theme";
import { supabase } from "../lib/supabase";
import { notifyDashboardSceneConfigurationChanged } from "./home-dashboard/dashboard-scene-config";
import { ZONES_STORAGE_KEY } from "./zone-management-screen";

type DeploymentChannel = {
  channel: number;
  name: string;
  site: SiteSpec;
  priority: ChannelPriority;
};

type SetupPayload = Record<string, unknown> & {
  channels: unknown[];
};

function toSetupPayload(payload: Record<string, unknown>): SetupPayload {
  if (!Array.isArray(payload.channels)) {
    throw new Error("Saved deployment setup has no channel list.");
  }
  return { ...payload, channels: payload.channels };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function isRoomKind(value: unknown): value is RoomKind | "auto" {
  return value === "auto" || ROOM_KIND_ORDER.some((kind) => kind === value);
}

function readDeployments(payload: Record<string, unknown>): DeploymentChannel[] {
  if (!Array.isArray(payload.channels)) {
    throw new Error("Saved deployment setup has no channel list.");
  }

  return payload.channels.map((rawChannel, index) => {
    const channelData = asRecord(rawChannel);
    if (!channelData) throw new Error(`Deployment channel ${index + 1} is invalid.`);
    const channel = Number(channelData.channel);
    if (!Number.isInteger(channel) || channel < 1) {
      throw new Error(`Deployment channel ${index + 1} has an invalid number.`);
    }

    const roomData = Array.isArray(channelData.rooms)
      ? asRecord(channelData.rooms[0])
      : null;
    const name = typeof roomData?.name === "string" && roomData.name.trim()
      ? roomData.name.trim()
      : `Deployment ${channel}`;
    const savedSite = asRecord(roomData?.site);
    const kind = isRoomKind(roomData?.place_type)
      ? roomData.place_type
      : isRoomKind(savedSite?.kind)
        ? savedSite.kind
        : "auto";
    const floor = FLOOR_ORDER.find((item) => item === savedSite?.floor);
    const site: SiteSpec = {
      kind,
      ...(floor ? { floor } : {}),
      ...(typeof savedSite?.open === "boolean" ? { open: savedSite.open } : {}),
    };
    const effectivePriority = channelData.allocation_priority ?? channelData.priority_status;

    return {
      channel,
      name,
      site: {
        ...site,
        ...(kind === "custom" && site.open === undefined
          ? { open: resolveSite(name, site).open }
          : {}),
      },
      priority: effectivePriority === "high" ? "high" : "low",
    };
  });
}

async function syncLocalDeploymentCache(
  previous: DeploymentChannel[],
  updated: DeploymentChannel[],
) {
  try {
    const [rawSiteSpecs, rawZones] = await Promise.all([
      AsyncStorage.getItem(SITE_SPECS_STORAGE_KEY),
      AsyncStorage.getItem(ZONES_STORAGE_KEY),
    ]);
    const storedSiteSpecs = rawSiteSpecs
      ? asRecord(JSON.parse(rawSiteSpecs))
      : null;
    const siteSpecs = { ...(storedSiteSpecs ?? {}) } as Record<string, SiteSpec>;
    const updatedByChannel = new Map(updated.map((deployment) => [deployment.channel, deployment]));

    previous.forEach((deployment) => {
      const current = updatedByChannel.get(deployment.channel);
      if (current && current.name !== deployment.name) {
        delete siteSpecs[siteKey(deployment.name)];
      }
    });
    updated.forEach((deployment) => {
      siteSpecs[siteKey(deployment.name)] = deployment.site;
    });

    const writes: Promise<void>[] = [
      AsyncStorage.setItem(SITE_SPECS_STORAGE_KEY, JSON.stringify(siteSpecs)),
    ];
    if (rawZones) {
      const storedZones: unknown = JSON.parse(rawZones);
      if (Array.isArray(storedZones)) {
        const zones = storedZones.map((rawZone) => {
          const zone = asRecord(rawZone);
          if (!zone) return rawZone;
          const deployment = updatedByChannel.get(Number(zone.channel));
          return deployment
            ? {
                ...zone,
                name: deployment.name,
                site: deployment.site,
                priority: deployment.priority,
              }
            : rawZone;
        });
        writes.push(AsyncStorage.setItem(ZONES_STORAGE_KEY, JSON.stringify(zones)));
      }
    }
    await Promise.all(writes);
  } catch (error) {
    console.warn("[device-deployment] Could not sync local deployment cache", error);
  }
}

export function DeviceDeploymentEditor({
  hubId,
  canEdit,
}: {
  hubId: string;
  canEdit: boolean;
}) {
  const { colors: c } = useTheme();
  const styles = makeStyles(c);
  const [setupPayload, setSetupPayload] = useState<SetupPayload | null>(null);
  const [deployments, setDeployments] = useState<DeploymentChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [successModalVisible, setSuccessModalVisible] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => supabase
        .from("device_setups")
        .select("setup_payload")
        .eq("hub_id", hubId)
        .maybeSingle())
      .then(({ data, error: loadError }) => {
        if (!active) return;
        if (loadError) throw loadError;
        setError("");
        const payload = asRecord(data?.setup_payload);
        if (!payload) {
          setSetupPayload(null);
          setDeployments([]);
          return;
        }
        const setup = toSetupPayload(payload);
        setDeployments(readDeployments(setup));
        setSetupPayload(setup);
      })
      .catch((loadError: unknown) => {
        if (!active) return;
        console.error("[device-deployment] Could not load setup:", loadError);
        setError(loadError instanceof Error ? loadError.message : "Could not load deployment settings.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hubId]);

  const updateDeployment = (
    channel: number,
    update: Partial<Pick<DeploymentChannel, "name" | "site" | "priority">>,
  ) => {
    setDeployments((current) =>
      current.map((deployment) =>
        deployment.channel === channel ? { ...deployment, ...update } : deployment,
      ),
    );
  };

  const saveSetup = async () => {
    if (!canEdit) {
      setError("Only the device owner can edit deployment settings.");
      return;
    }
    if (!setupPayload) return;
    const invalid = deployments.find(
      (deployment) => !deployment.name.trim() || deployment.name.trim().length > 60,
    );
    if (invalid) {
      setError(`Enter a deployment name between 1 and 60 characters for Channel ${invalid.channel}.`);
      return;
    }

    setSaving(true);
    setError("");
    try {
      const channels = setupPayload.channels.map((rawChannel) => {
        const channelData = asRecord(rawChannel);
        if (!channelData) return rawChannel;
        const channelNumber = Number(channelData.channel);
        const edit = deployments.find((deployment) => deployment.channel === channelNumber);
        if (!edit) return rawChannel;

        const rooms = Array.isArray(channelData.rooms) ? channelData.rooms : [];
        const [rawRoom, ...otherRooms] = rooms;
        const roomData = asRecord(rawRoom) ?? {};
        const siteData = asRecord(roomData.site) ?? {};
        const kind = edit.site.kind ?? "auto";
        const site: Record<string, unknown> = {
          ...siteData,
          kind,
        };
        if (edit.site.floor) site.floor = edit.site.floor;
        else delete site.floor;
        if (typeof edit.site.open === "boolean") site.open = edit.site.open;
        else delete site.open;

        const updatedRoom = {
          ...roomData,
          name: edit.name.trim(),
          place_type: kind,
          site,
        };
        const updatedChannel: Record<string, unknown> = {
          ...channelData,
          priority_status: edit.priority,
          rooms: [updatedRoom, ...otherRooms],
        };
        if ("allocation_priority" in channelData) {
          updatedChannel.allocation_priority = edit.priority;
        }
        return updatedChannel;
      });
      const updatedPayload: SetupPayload = { ...setupPayload, channels };
      const { data, error: saveError } = await supabase
        .from("device_setups")
        .update({
          setup_payload: updatedPayload,
          updated_at: new Date().toISOString(),
        })
        .eq("hub_id", hubId)
        .select("setup_payload")
        .maybeSingle();
      if (saveError) throw saveError;
      if (!data) throw new Error("No setup was updated. Confirm that you own this device.");
      const savedPayload = asRecord(data.setup_payload);
      if (!savedPayload) throw new Error("The updated deployment settings could not be verified.");
      const verifiedPayload = toSetupPayload(savedPayload);
      const previousDeployments = readDeployments(setupPayload);
      const updatedDeployments = readDeployments(verifiedPayload);
      await syncLocalDeploymentCache(previousDeployments, updatedDeployments);
      setSetupPayload(verifiedPayload);
      setDeployments(updatedDeployments);
      notifyDashboardSceneConfigurationChanged();
      setSuccessModalVisible(true);
      setEditing(false);
    } catch (saveError) {
      console.error("[device-deployment] Could not save setup:", saveError);
      setError(saveError instanceof Error ? saveError.message : "Could not save deployment settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ContentCard eyebrow="Deployment settings">
      <View style={styles.header}>
        <View style={styles.headingIcon}>
          <Ionicons name="business-outline" size={scale(19)} color={c.orange} />
        </View>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Deployment settings</Text>
          <Text style={styles.subtitle}>Names, place illustrations, and priorities.</Text>
        </View>
        {canEdit && !loading && setupPayload && deployments.length > 0 && !editing ? (
          <Pressable
            onPress={() => {
              setError("");
              setEditing(true);
            }}
            accessibilityRole="button"
            style={styles.editButton}
          >
            <Ionicons name="create-outline" size={scale(14)} color={c.orange} />
            <Text style={styles.editButtonText}>Edit deployments</Text>
          </Pressable>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={c.orange} />
          <Text style={styles.subtitle}>Loading deployment settings...</Text>
        </View>
      ) : deployments.length === 0 && !error ? (
        <Text style={styles.subtitle}>No deployment setup is saved for this device yet.</Text>
      ) : (
        <>
          {!canEdit ? (
            <Text style={styles.readOnly}>You can view these settings, but only the device owner can edit them.</Text>
          ) : null}
          {deployments.map((deployment) => {
            const selectedKind = deployment.site.kind ?? "auto";
            const resolvedSite = resolveSite(deployment.name, deployment.site);
            const priorityOption = CHANNEL_PRIORITIES.find(
              (option) => option.value === deployment.priority,
            ) ?? CHANNEL_PRIORITIES[0];
            return (
              <View key={deployment.channel} style={styles.deployment}>
                <Text style={styles.channelTitle}>Channel {deployment.channel}</Text>
                <Text style={styles.fieldLabel}>Deployment name</Text>
                {editing ? (
                  <TextInput
                    value={deployment.name}
                    onChangeText={(name) => updateDeployment(deployment.channel, { name })}
                    editable={!saving}
                    maxLength={60}
                    placeholder="Name this deployment"
                    placeholderTextColor={c.muted}
                    style={styles.input}
                  />
                ) : (
                  <Text style={styles.value}>{deployment.name}</Text>
                )}

                <Text style={styles.fieldLabel}>Place illustration</Text>
                {editing ? (
                  <View style={styles.chipRow}>
                    {(["auto", ...ROOM_KIND_ORDER] as const).map((kind) => {
                      const selected = selectedKind === kind;
                      const label = kind === "auto"
                        ? `Auto · ${ROOM_LABEL[resolvedSite.kind]}`
                        : ROOM_LABEL[kind];
                      return (
                        <Pressable
                          key={kind}
                          disabled={saving}
                          onPress={() => updateDeployment(deployment.channel, {
                            site: {
                              kind,
                              ...(kind === "custom" ? { open: false } : {}),
                            },
                          })}
                          accessibilityRole="button"
                          accessibilityState={{ selected, disabled: saving }}
                          style={[styles.chip, selected && styles.chipSelected]}
                        >
                          <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={styles.value}>
                    {resolvedSite.label}{selectedKind === "auto" ? " · Auto" : ""}
                    {selectedKind === "custom" ? ` · ${resolvedSite.open ? "Open-air" : "Indoor"}` : ""}
                  </Text>
                )}
                {editing && selectedKind === "custom" ? (
                  <View style={styles.chipRow}>
                    {[
                      { label: "Indoor", open: false },
                      { label: "Open-air", open: true },
                    ].map((choice) => {
                      const selected = resolvedSite.open === choice.open;
                      return (
                        <Pressable
                          key={choice.label}
                          disabled={saving}
                          onPress={() => updateDeployment(deployment.channel, {
                            site: { ...deployment.site, open: choice.open },
                          })}
                          accessibilityRole="button"
                          accessibilityState={{ selected, disabled: saving }}
                          style={[styles.chip, selected && styles.chipSelected]}
                        >
                          <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{choice.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <RoomPreview
                  name={deployment.name}
                  spec={deployment.site}
                  on
                  backgroundColor={c.surfaceMuted}
                  labelColor={c.muted}
                  style={styles.preview}
                />

                <Text style={styles.fieldLabel}>Priority</Text>
                {editing ? (
                  <View style={styles.priorityRow}>
                    {CHANNEL_PRIORITIES.map((option) => {
                      const selected = deployment.priority === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          disabled={saving}
                          onPress={() => updateDeployment(deployment.channel, { priority: option.value })}
                          accessibilityRole="button"
                          accessibilityState={{ selected, disabled: saving }}
                          style={[styles.priorityButton, selected && styles.prioritySelected]}
                        >
                          <Text style={[styles.priorityText, selected && styles.priorityTextSelected]}>
                            {option.label} · {option.percentage}%
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={styles.value}>
                    {priorityOption.label} priority · {priorityOption.percentage}% allocation
                  </Text>
                )}
              </View>
            );
          })}
          {editing ? (
            <View style={styles.editActions}>
              <Pressable
                onPress={() => {
                  if (setupPayload) setDeployments(readDeployments(setupPayload));
                  setError("");
                  setEditing(false);
                }}
                disabled={saving}
                accessibilityRole="button"
                style={[styles.cancelButton, saving && styles.disabled]}
              >
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => void saveSetup()}
                disabled={saving || deployments.length === 0}
                accessibilityRole="button"
                style={[styles.saveButton, (saving || deployments.length === 0) && styles.disabled]}
              >
                {saving ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Ionicons name="save-outline" size={scale(16)} color="#FFFFFF" />}
                <Text style={styles.saveText}>{saving ? "Saving..." : "Save changes"}</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Modal
        visible={successModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSuccessModalVisible(false)}
      >
        <View style={styles.successOverlay}>
          <View style={styles.successDialog} accessibilityViewIsModal>
            <View style={styles.successIcon}>
              <Ionicons name="checkmark" size={scale(25)} color={c.ok} />
            </View>
            <Text style={styles.successTitle}>Saved successfully</Text>
            <Text style={styles.successMessage}>
              Your deployment settings have been saved.
            </Text>
            <Pressable
              onPress={() => setSuccessModalVisible(false)}
              accessibilityRole="button"
              style={styles.successButton}
            >
              <Text style={styles.successButtonText}>Done</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </ContentCard>
  );
}

const makeStyles = (c: ReturnType<typeof useTheme>["colors"]) =>
  StyleSheet.create({
    header: { flexDirection: "row", alignItems: "center", gap: scale(10), marginBottom: scale(12) },
    headingIcon: { width: scale(34), height: scale(34), borderRadius: scale(11), alignItems: "center", justifyContent: "center", backgroundColor: c.accentSoft },
    headerCopy: { flex: 1 },
    title: { color: c.text, fontSize: scale(14), fontFamily: fonts.extrabold },
    subtitle: { color: c.muted, fontSize: scale(10), lineHeight: scale(15), fontFamily: fonts.medium, marginTop: scale(2) },
    editButton: { flexDirection: "row", alignItems: "center", gap: scale(5), borderWidth: 1, borderColor: c.line, borderRadius: scale(9), paddingHorizontal: scale(9), paddingVertical: scale(7) },
    editButtonText: { color: c.orange, fontSize: scale(9), fontFamily: fonts.bold },
    loading: { flexDirection: "row", alignItems: "center", gap: scale(9), paddingVertical: scale(12) },
    readOnly: { color: c.muted, fontSize: scale(10), fontFamily: fonts.medium, marginBottom: scale(10) },
    deployment: { borderTopWidth: 1, borderTopColor: c.line, paddingTop: scale(12), marginTop: scale(8) },
    channelTitle: { color: c.text, fontSize: scale(12), fontFamily: fonts.extrabold, marginBottom: scale(8) },
    fieldLabel: { color: c.text, fontSize: scale(10), fontFamily: fonts.bold, marginTop: scale(8), marginBottom: scale(5) },
    value: { color: c.text, fontSize: scale(11), fontFamily: fonts.medium },
    input: { color: c.text, backgroundColor: c.surfaceMuted, borderColor: c.line, borderWidth: 1, borderRadius: scale(9), paddingHorizontal: scale(10), paddingVertical: scale(8), fontSize: scale(11), fontFamily: fonts.medium },
    chipRow: { flexDirection: "row", flexWrap: "wrap", gap: scale(5), marginTop: scale(4) },
    chip: { borderWidth: 1, borderColor: c.line, backgroundColor: c.surfaceMuted, borderRadius: scale(8), paddingHorizontal: scale(8), paddingVertical: scale(6) },
    chipSelected: { borderColor: c.orange, backgroundColor: "rgba(249,115,22,0.12)" },
    chipText: { color: c.text, fontSize: scale(9), fontFamily: fonts.medium },
    chipTextSelected: { color: c.orange, fontFamily: fonts.bold },
    preview: { marginTop: scale(8) },
    priorityRow: { flexDirection: "row", gap: scale(8) },
    priorityButton: { flex: 1, alignItems: "center", borderWidth: 1, borderColor: c.line, backgroundColor: c.surfaceMuted, borderRadius: scale(8), paddingVertical: scale(9) },
    prioritySelected: { borderColor: c.orange, backgroundColor: c.orange },
    priorityText: { color: c.text, fontSize: scale(10), fontFamily: fonts.bold },
    priorityTextSelected: { color: "#FFFFFF" },
    editActions: { flexDirection: "row", gap: scale(8), marginTop: scale(14) },
    cancelButton: { flex: 1, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: c.line, borderRadius: scale(10), paddingVertical: scale(11) },
    cancelText: { color: c.text, fontSize: scale(10), fontFamily: fonts.bold },
    saveButton: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: scale(7), backgroundColor: c.orange, borderRadius: scale(10), paddingVertical: scale(11) },
    saveText: { color: "#FFFFFF", fontSize: scale(10), fontFamily: fonts.extrabold },
    successOverlay: { flex: 1, justifyContent: "center", alignItems: "center", padding: scale(22), backgroundColor: "rgba(0,0,0,0.55)" },
    successDialog: { width: "100%", maxWidth: scale(340), alignItems: "center", padding: scale(22), borderWidth: 1, borderColor: c.line, borderRadius: scale(20), backgroundColor: c.surface },
    successIcon: { width: scale(54), height: scale(54), borderRadius: scale(27), alignItems: "center", justifyContent: "center", backgroundColor: c.surfaceMuted },
    successTitle: { color: c.text, fontSize: scale(15), fontFamily: fonts.extrabold, marginTop: scale(14) },
    successMessage: { color: c.muted, fontSize: scale(10), lineHeight: scale(15), fontFamily: fonts.medium, textAlign: "center", marginTop: scale(5) },
    successButton: { width: "100%", alignItems: "center", borderRadius: scale(10), backgroundColor: c.orange, paddingVertical: scale(11), marginTop: scale(18) },
    successButtonText: { color: "#FFFFFF", fontSize: scale(10), fontFamily: fonts.extrabold },
    disabled: { opacity: 0.6 },
    error: { color: c.danger, fontSize: scale(10), fontFamily: fonts.medium, marginTop: scale(8) },
  });
