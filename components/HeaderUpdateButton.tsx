import React, { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity } from "react-native";
import DeviceInfo from "react-native-device-info";
import { Icon } from "react-native-elements";
import AppUpdateService, { AppUpdateState } from "../services/AppUpdateService";
import { BORDER_RADIUS, COLORS, SHADOWS } from "../theme/theme";

export const hayActualizacionDisponible = (
  state: AppUpdateState,
  installedVersionCode = Number(DeviceInfo.getBuildNumber()),
): boolean => {
  const update = state.update;
  if (!update || state.phase === "idle") return false;
  if (!Number.isFinite(installedVersionCode)) return true;
  return update.versionCode > installedVersionCode;
};

export default function HeaderUpdateButton({ onOpen }: { onOpen?: () => void }) {
  const [state, setState] = useState<AppUpdateState>(AppUpdateService.getState());

  useEffect(() => {
    return AppUpdateService.subscribe(setState);
  }, []);

  if (!hayActualizacionDisponible(state)) {
    return null;
  }

  return (
    <TouchableOpacity
      style={styles.button}
      onPress={() => {
        onOpen?.();
        void AppUpdateService.abrirActualizacion();
      }}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel="Actualización"
      accessibilityHint={`Abrir actualización a versión ${state.update?.versionApp ?? ""}`}
    >
      <Icon name="system-update" type="material" size={16} color={COLORS.primary} />
      <Text style={styles.text}>Actualización</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#fff",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BORDER_RADIUS.round,
    ...SHADOWS.small,
  },
  text: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: "700",
  },
});
