import { useCallback, useEffect, useState } from "react";
import {
  Plus,
  QrCode,
  RefreshCw,
  Store,
  Trash2,
  UtensilsCrossed,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { VegNonVegIcon } from "@/components/VegNonVegIcon";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { formatINR, rupeesToPaise } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const restaurantsSchema = z.object({
  restaurants: z.array(
    z.object({
      id: z.string(),
      owner_user_id: z.string(),
      name: z.string(),
      area: z.string(),
      address: z.string(),
      lat: z.number(),
      lng: z.number(),
      is_open: z.boolean(),
      avg_prep_mins: z.number(),
      menu_item_count: z.number().optional(),
      owner: z
        .object({
          id: z.string(),
          phone: z.string(),
          full_name: z.string().nullable(),
        })
        .nullable()
        .optional(),
    })
  ),
});

const financeSnapshotSchema = z.object({
  reconciliation: z.object({
    date_ist: z.string(),
    order_counts: z.object({
      total: z.number(),
      delivered: z.number(),
      active: z.number(),
      cancelled_free: z.number(),
      cancelled_post_accept: z.number(),
    }),
    total_inflow_paise: z.number(),
    active_escrow_held_paise: z.number(),
    net_platform_margin_paise: z.number(),
    is_reconciled: z.boolean(),
  }),
  urgent_payouts: z.array(z.unknown()),
});

const adminMenuSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      restaurant_id: z.string(),
      name: z.string(),
      category: z.string(),
      is_veg: z.boolean(),
      dine_in_price_paise: z.number().int().positive(),
      is_available: z.boolean(),
    })
  ),
});

const qrResponseSchema = z.object({
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  area: z.string(),
  qr_payload: z.string(),
  qr_data_url: z.string(),
});

type AdminRestaurant = z.infer<typeof restaurantsSchema>["restaurants"][number];
type FinanceSnapshot = z.infer<typeof financeSnapshotSchema>;
type AdminMenuItem = z.infer<typeof adminMenuSchema>["items"][number];

export default function AdminDashboardScreen() {
  const [restaurants, setRestaurants] = useState<AdminRestaurant[]>([]);
  const [snapshot, setSnapshot] = useState<FinanceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add Restaurant modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newArea, setNewArea] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [newLat, setNewLat] = useState("16.4971");
  const [newLng, setNewLng] = useState("80.656");
  const [newOwnerPhone, setNewOwnerPhone] = useState("");
  const [creating, setCreating] = useState(false);

  // Restaurant Manager / Menu CRUD modal
  const [managingRest, setManagingRest] = useState<AdminRestaurant | null>(null);
  const [menuItems, setMenuItems] = useState<AdminMenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [itemName, setItemName] = useState("");
  const [itemCategory, setItemCategory] = useState("Mains");
  const [itemRupees, setItemRupees] = useState("");
  const [itemIsVeg, setItemIsVeg] = useState(true);
  const [menuBusy, setMenuBusy] = useState(false);

  // QR Standee modal
  const [qrModalData, setQrModalData] = useState<z.infer<typeof qrResponseSchema> | null>(null);
  const [qrBusy, setQrBusy] = useState(false);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [restRes, finRes] = await Promise.all([
        apiGet("/api/admin/restaurants", { schema: restaurantsSchema }),
        apiGet("/api/admin/finance", { schema: financeSnapshotSchema }).catch(
          () => null
        ),
      ]);
      setRestaurants(restRes.restaurants);
      setSnapshot(finRes);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not load admin dashboard."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const handleToggleOpen = async (rest: AdminRestaurant, nextOpen: boolean) => {
    setRestaurants((prev) =>
      prev.map((r) => (r.id === rest.id ? { ...r, is_open: nextOpen } : r))
    );
    try {
      await apiPatch(`/api/admin/restaurants/${encodeURIComponent(rest.id)}`, {
        is_open: nextOpen,
      });
    } catch (err) {
      setRestaurants((prev) =>
        prev.map((r) => (r.id === rest.id ? { ...r, is_open: !nextOpen } : r))
      );
      Alert.alert(
        "Update Failed",
        err instanceof Error ? err.message : "Could not update status."
      );
    }
  };

  const handleCreateRestaurant = async () => {
    const lat = Number(newLat);
    const lng = Number(newLng);
    if (!newName.trim() || !newArea.trim() || !newAddress.trim() || !newOwnerPhone.trim()) {
      Alert.alert("Missing Fields", "Please fill in all restaurant details.");
      return;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      Alert.alert("Invalid Coordinates", "Enter valid numeric lat/lng values.");
      return;
    }
    setCreating(true);
    try {
      await apiPost("/api/admin/restaurants", {
        name: newName.trim(),
        area: newArea.trim(),
        address: newAddress.trim(),
        lat,
        lng,
        owner_phone: newOwnerPhone.trim(),
      });
      setAddOpen(false);
      setNewName("");
      setNewArea("");
      setNewAddress("");
      setNewOwnerPhone("");
      await loadData(true);
    } catch (err) {
      Alert.alert(
        "Create Failed",
        err instanceof Error ? err.message : "Could not create restaurant."
      );
    } finally {
      setCreating(false);
    }
  };

  const openMenuManager = async (rest: AdminRestaurant) => {
    setManagingRest(rest);
    setMenuLoading(true);
    try {
      const res = await apiGet(
        `/api/admin/restaurants/${encodeURIComponent(rest.id)}/menu`,
        { schema: adminMenuSchema }
      );
      setMenuItems(res.items);
    } catch (err) {
      Alert.alert(
        "Load Failed",
        err instanceof Error ? err.message : "Could not load menu."
      );
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAddMenuItem = async () => {
    if (!managingRest) return;
    let paise: number;
    try {
      paise = rupeesToPaise(itemRupees.trim());
    } catch {
      Alert.alert("Invalid Price", "Enter a valid Rupee price (e.g. 180 or 180.50).");
      return;
    }
    if (itemName.trim().length < 2 || paise <= 0) {
      Alert.alert("Invalid Item", "Enter a dish name and positive price.");
      return;
    }
    setMenuBusy(true);
    try {
      await apiPost(
        `/api/admin/restaurants/${encodeURIComponent(managingRest.id)}/menu`,
        {
          name: itemName.trim(),
          category: itemCategory.trim() || "Mains",
          is_veg: itemIsVeg,
          dine_in_price_paise: paise,
          is_available: true,
        }
      );
      setItemName("");
      setItemRupees("");
      await openMenuManager(managingRest);
      void loadData(true);
    } catch (err) {
      Alert.alert(
        "Add Dish Failed",
        err instanceof Error ? err.message : "Please try again."
      );
    } finally {
      setMenuBusy(false);
    }
  };

  const handleToggleAdminItem = async (item: AdminMenuItem, next: boolean) => {
    setMenuItems((prev) =>
      prev.map((m) => (m.id === item.id ? { ...m, is_available: next } : m))
    );
    try {
      await apiPatch(`/api/admin/menu/${encodeURIComponent(item.id)}`, {
        is_available: next,
      });
    } catch {
      setMenuItems((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, is_available: !next } : m))
      );
    }
  };

  const handleDeleteAdminItem = (item: AdminMenuItem) => {
    if (!managingRest) return;
    Alert.alert("Delete Dish?", `Delete ${item.name}?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setMenuBusy(true);
            try {
              await apiDelete(`/api/admin/menu/${encodeURIComponent(item.id)}`);
              await openMenuManager(managingRest);
            } finally {
              setMenuBusy(false);
            }
          })();
        },
      },
    ]);
  };

  const openQrStandee = async (rest: AdminRestaurant) => {
    setQrBusy(true);
    try {
      const res = await apiGet(
        `/api/admin/restaurants/${encodeURIComponent(rest.id)}/qr`,
        { schema: qrResponseSchema }
      );
      setQrModalData(res);
    } catch (err) {
      Alert.alert(
        "QR Error",
        err instanceof Error ? err.message : "Could not load Counter QR."
      );
    } finally {
      setQrBusy(false);
    }
  };

  const handleRotateQr = () => {
    if (!qrModalData) return;
    Alert.alert(
      "Regenerate Counter QR?",
      "This immediately revokes the previously printed QR standee!",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Regenerate",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setQrBusy(true);
              try {
                await apiPatch(
                  `/api/admin/restaurants/${encodeURIComponent(qrModalData.restaurant_id)}`,
                  { regenerate_qr: true }
                );
                const res = await apiGet(
                  `/api/admin/restaurants/${encodeURIComponent(qrModalData.restaurant_id)}/qr`,
                  { schema: qrResponseSchema }
                );
                setQrModalData(res);
                Alert.alert("Rotated", "New Counter QR generated.");
              } finally {
                setQrBusy(false);
              }
            })();
          },
        },
      ]
    );
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadData(true)}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Daily KPI Strip */}
        {snapshot ? (
          <View style={styles.kpiGrid}>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Today Orders (IST)</Text>
              <Text style={styles.kpiValue}>
                {snapshot.reconciliation.order_counts.total}
              </Text>
              <Text style={styles.kpiSub}>
                {snapshot.reconciliation.order_counts.active} active
              </Text>
            </View>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Total Inflow</Text>
              <Text style={[styles.kpiValue, { color: COLORS.success }]}>
                {formatINR(snapshot.reconciliation.total_inflow_paise)}
              </Text>
              <Text style={styles.kpiSub}>
                {snapshot.reconciliation.is_reconciled ? "Reconciled" : "Mismatch"}
              </Text>
            </View>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Urgent Payouts</Text>
              <Text
                style={[
                  styles.kpiValue,
                  {
                    color:
                      snapshot.urgent_payouts.length > 0
                        ? COLORS.pink
                        : COLORS.success,
                  },
                ]}
              >
                {snapshot.urgent_payouts.length}
              </Text>
              <Text style={styles.kpiSub}>Retry / Manual</Text>
            </View>
            <View style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Partner Outlets</Text>
              <Text style={styles.kpiValue}>{restaurants.length}</Text>
              <Text style={styles.kpiSub}>
                {restaurants.filter((r) => r.is_open).length} open
              </Text>
            </View>
          </View>
        ) : null}

        <View style={styles.betweenRow}>
          <Text style={styles.sectionTitle}>Partner Restaurants</Text>
          <Pressable onPress={() => setAddOpen(true)} style={styles.addBtn}>
            <Plus size={14} color={COLORS.white} />
            <Text style={styles.addBtnText}>Add Outlet</Text>
          </Pressable>
        </View>

        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {loading ? (
          <ActivityIndicator color={COLORS.accent} style={{ marginVertical: 24 }} />
        ) : restaurants.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.mutedSmall}>No partner restaurants yet.</Text>
          </View>
        ) : (
          restaurants.map((rest) => (
            <View key={rest.id} style={styles.card}>
              <View style={styles.betweenRow}>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={styles.row}>
                    <Store size={15} color={COLORS.primary} />
                    <Text style={styles.restName} numberOfLines={1}>
                      {rest.name}
                    </Text>
                  </View>
                  <Text style={styles.mutedSmall}>
                    {rest.area} • {rest.menu_item_count ?? 0} dishes •{" "}
                    {rest.avg_prep_mins}m prep
                  </Text>
                  {rest.owner ? (
                    <Text style={styles.mutedTiny} selectable>
                      Owner: {rest.owner.full_name || "Partner"} ({rest.owner.phone})
                    </Text>
                  ) : null}
                </View>
                <Switch
                  value={rest.is_open}
                  onValueChange={(v) => void handleToggleOpen(rest, v)}
                  trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
                  thumbColor={COLORS.white}
                />
              </View>
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => void openMenuManager(rest)}
                  style={styles.outlineBtn}
                >
                  <UtensilsCrossed size={14} color={COLORS.primary} />
                  <Text style={styles.outlineBtnText}>Manage Menu</Text>
                </Pressable>
                <Pressable
                  disabled={qrBusy}
                  onPress={() => void openQrStandee(rest)}
                  style={styles.greenOutlineBtn}
                >
                  <QrCode size={14} color={COLORS.accentDark} />
                  <Text style={styles.greenOutlineBtnText}>Counter QR</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Add Restaurant Modal */}
      <Modal
        visible={addOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setAddOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.betweenRow}>
              <Text style={styles.modalTitle}>Add Partner Restaurant</Text>
              <Pressable onPress={() => setAddOpen(false)}>
                <X size={20} color={COLORS.primary} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={{ gap: 8 }}>
              <TextInput
                value={newName}
                onChangeText={setNewName}
                placeholder="Restaurant Name"
                placeholderTextColor={COLORS.textSubtle}
                style={styles.input}
              />
              <TextInput
                value={newArea}
                onChangeText={setNewArea}
                placeholder="Area (e.g. Benz Circle)"
                placeholderTextColor={COLORS.textSubtle}
                style={styles.input}
              />
              <TextInput
                value={newAddress}
                onChangeText={setNewAddress}
                placeholder="Full Street Address"
                placeholderTextColor={COLORS.textSubtle}
                style={styles.input}
              />
              <View style={styles.actionRow}>
                <TextInput
                  value={newLat}
                  onChangeText={setNewLat}
                  placeholder="Lat"
                  keyboardType="numeric"
                  style={[styles.input, { flex: 1 }]}
                />
                <TextInput
                  value={newLng}
                  onChangeText={setNewLng}
                  placeholder="Lng"
                  keyboardType="numeric"
                  style={[styles.input, { flex: 1 }]}
                />
              </View>
              <TextInput
                value={newOwnerPhone}
                onChangeText={setNewOwnerPhone}
                placeholder="Owner Phone (+91...)"
                placeholderTextColor={COLORS.textSubtle}
                keyboardType="phone-pad"
                style={styles.input}
              />
              <Pressable
                disabled={creating}
                onPress={() => void handleCreateRestaurant()}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>
                  {creating ? "Creating..." : "Create Restaurant"}
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Menu CRUD Modal */}
      <Modal
        visible={Boolean(managingRest)}
        animationType="slide"
        onRequestClose={() => setManagingRest(null)}
      >
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.modalHeaderBar}>
            <Text style={styles.modalTitle} numberOfLines={1}>
              Menu • {managingRest?.name}
            </Text>
            <Pressable onPress={() => setManagingRest(null)}>
              <X size={22} color={COLORS.primary} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>Add Dine-In Dish</Text>
              <TextInput
                value={itemName}
                onChangeText={setItemName}
                placeholder="Dish name"
                placeholderTextColor={COLORS.textSubtle}
                style={styles.input}
              />
              <View style={styles.actionRow}>
                <TextInput
                  value={itemCategory}
                  onChangeText={setItemCategory}
                  placeholder="Category"
                  placeholderTextColor={COLORS.textSubtle}
                  style={[styles.input, { flex: 1.3 }]}
                />
                <TextInput
                  value={itemRupees}
                  onChangeText={setItemRupees}
                  placeholder="₹ Price"
                  placeholderTextColor={COLORS.textSubtle}
                  keyboardType="decimal-pad"
                  style={[styles.input, { flex: 1 }]}
                />
              </View>
              <View style={styles.betweenRow}>
                <View style={styles.row}>
                  <VegNonVegIcon isVeg={itemIsVeg} size={14} />
                  <Text style={styles.mutedSmall}>
                    {itemIsVeg ? "Vegetarian" : "Non-Veg"}
                  </Text>
                </View>
                <Switch
                  value={itemIsVeg}
                  onValueChange={setItemIsVeg}
                  trackColor={{ false: COLORS.danger, true: COLORS.veg }}
                  thumbColor={COLORS.white}
                />
              </View>
              <Pressable
                disabled={menuBusy}
                onPress={() => void handleAddMenuItem()}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>
                  {menuBusy ? "Saving..." : "Add Dish"}
                </Text>
              </Pressable>
            </View>

            {menuLoading ? (
              <ActivityIndicator color={COLORS.accent} />
            ) : (
              menuItems.map((m) => (
                <View key={m.id} style={styles.menuRow}>
                  <VegNonVegIcon isVeg={m.is_veg} size={14} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.restName}>{m.name}</Text>
                    <Text style={styles.mutedSmall}>
                      {m.category} • {formatINR(m.dine_in_price_paise)}
                    </Text>
                  </View>
                  <Switch
                    value={m.is_available}
                    onValueChange={(v) => void handleToggleAdminItem(m, v)}
                    trackColor={{ false: COLORS.inputBorder, true: COLORS.accent }}
                    thumbColor={COLORS.white}
                  />
                  <Pressable onPress={() => handleDeleteAdminItem(m)}>
                    <Trash2 size={16} color={COLORS.danger} />
                  </Pressable>
                </View>
              ))
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* QR Standee Modal */}
      <Modal
        visible={Boolean(qrModalData)}
        transparent
        animationType="fade"
        onRequestClose={() => setQrModalData(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { alignItems: "center" }]}>
            <Text style={styles.modalTitle}>{qrModalData?.restaurant_name}</Text>
            <Text style={styles.mutedSmall}>
              {qrModalData?.area} • HMAC-Signed Counter QR
            </Text>
            {qrModalData?.qr_data_url ? (
              <Image
                source={{ uri: qrModalData.qr_data_url }}
                style={{ width: 220, height: 220 }}
                resizeMode="contain"
              />
            ) : null}
            <View style={[styles.actionRow, { width: "100%" }]}>
              <Pressable onPress={handleRotateQr} style={styles.outlineBtn}>
                <RefreshCw size={14} color={COLORS.danger} />
                <Text style={[styles.outlineBtnText, { color: COLORS.danger }]}>
                  Regenerate
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setQrModalData(null)}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>Close</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: COLORS.background },
  content: { padding: 16, gap: 12, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  betweenRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  kpiCard: {
    width: "48.5%",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
    padding: 12,
    gap: 2,
  },
  kpiLabel: { fontSize: 10, fontWeight: "700", color: COLORS.textMuted },
  kpiValue: {
    fontSize: 19,
    fontWeight: "900",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  kpiSub: { fontSize: 10, fontWeight: "700", color: COLORS.textSubtle },
  sectionTitle: { fontSize: 15, fontWeight: "800", color: COLORS.text },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  addBtnText: { color: COLORS.white, fontSize: 12, fontWeight: "800" },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  errorText: { fontSize: 12, color: COLORS.danger, fontWeight: "600" },
  emptyCard: {
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.border,
    padding: 20,
    alignItems: "center",
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 14,
    gap: 10,
  },
  restName: { fontSize: 14, fontWeight: "800", color: COLORS.text },
  mutedSmall: { fontSize: 11, color: COLORS.textMuted },
  mutedTiny: { fontSize: 10, color: COLORS.textSubtle },
  actionRow: { flexDirection: "row", gap: 8 },
  outlineBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  outlineBtnText: { fontSize: 12, fontWeight: "800", color: COLORS.primary },
  greenOutlineBtn: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(0,168,89,0.3)",
    backgroundColor: COLORS.accentSoft,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  greenOutlineBtnText: { fontSize: 12, fontWeight: "800", color: COLORS.accentDark },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(17,24,39,0.5)",
    justifyContent: "center",
    padding: 18,
  },
  modalCard: {
    backgroundColor: COLORS.white,
    borderRadius: 18,
    padding: 18,
    gap: 10,
    maxHeight: "88%",
  },
  modalHeaderBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  modalTitle: { fontSize: 16, fontWeight: "800", color: COLORS.text, flex: 1 },
  input: {
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 12,
    color: COLORS.text,
    fontSize: 13,
  },
  primaryBtn: {
    flex: 1,
    height: 42,
    borderRadius: 10,
    backgroundColor: COLORS.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { color: COLORS.white, fontSize: 13, fontWeight: "800" },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    padding: 12,
  },
});
