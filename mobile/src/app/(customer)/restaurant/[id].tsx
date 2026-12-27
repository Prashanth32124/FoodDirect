import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  BadgePercent,
  Clock,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { useCart } from "@/context/CartContext";
import { apiGet } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const restaurantMenuSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    area: z.string(),
    address: z.string(),
    is_open: z.boolean(),
    avg_prep_mins: z.number(),
    verified_dine_in: z.boolean().optional(),
  }),
  menu_items: z.array(
    z.object({
      id: z.string(),
      restaurant_id: z.string(),
      name: z.string(),
      category: z.string(),
      is_veg: z.boolean(),
      dine_in_price_paise: z.number().int().positive(),
      base_price_paise: z.number().int().positive().optional(),
      gst_paise: z.number().int().nonnegative().optional(),
      display_price_paise: z.number().int().positive().optional(),
      is_available: z.boolean(),
      menu_proof_photo_url: z.string().nullable().optional(),
    })
  ),
});

type MenuPayload = z.infer<typeof restaurantMenuSchema>;
type MenuItem = MenuPayload["menu_items"][number];

export default function RestaurantMenuScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const {
    addItem,
    updateQty,
    getItemQty,
    itemCount,
    estimatedSubtotalPaise,
    restaurant: cartRestaurant,
  } = useCart();

  const [payload, setPayload] = useState<MenuPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [vegOnly, setVegOnly] = useState(false);
  const [search, setSearch] = useState("");

  const loadMenu = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiGet(`/api/restaurants/${encodeURIComponent(id)}`, {
        schema: restaurantMenuSchema,
      });
      setPayload(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load restaurant menu."
      );
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  const groupedCategories = useMemo(() => {
    const items = payload?.menu_items ?? [];
    const q = search.trim().toLowerCase();

    const filtered = items.filter((item) => {
      if (vegOnly && !item.is_veg) return false;
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !item.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    const groups = new Map<string, MenuItem[]>();
    for (const item of filtered) {
      const list = groups.get(item.category) ?? [];
      list.push(item);
      groups.set(item.category, list);
    }
    return [...groups.entries()];
  }, [payload?.menu_items, search, vegOnly]);

  if (loading) {
    return (
      <SafeAreaView style={styles.centerState} edges={["left", "right", "bottom"]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.mutedText}>Loading verified dine-in menu...</Text>
      </SafeAreaView>
    );
  }

  if (error || !payload) {
    return (
      <SafeAreaView style={styles.centerState} edges={["left", "right", "bottom"]}>
        <Text style={styles.errorText}>{error ?? "Restaurant not found."}</Text>
        <Pressable
          onPress={() => {
            void loadMenu();
          }}
          style={styles.retryBtn}
        >
          <Text style={styles.retryBtnText}>Retry</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  const { restaurant } = payload;

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          itemCount > 0 && styles.contentWithStickyBar,
        ]}
      >
        {/* Restaurant Header Card */}
        <View style={styles.headerCard}>
          <View style={styles.verifiedPill}>
            <BadgePercent size={12} color={COLORS.white} />
            <Text style={styles.verifiedPillText}>
              ₹0 Markup • Verified Dine-In Menu
            </Text>
          </View>
          <Text style={styles.restName}>{restaurant.name}</Text>
          <Text style={styles.restAddress}>{restaurant.address}</Text>
          <View style={styles.metaRow}>
            <View style={styles.metaItem}>
              <Clock size={14} color={COLORS.accent} />
              <Text style={styles.metaText}>
                ~{restaurant.avg_prep_mins} mins prep
              </Text>
            </View>
            <View
              style={[
                styles.statusBadge,
                restaurant.is_open ? styles.statusOpen : styles.statusClosed,
              ]}
            >
              <Text
                style={[
                  styles.statusText,
                  restaurant.is_open
                    ? styles.statusTextOpen
                    : styles.statusTextClosed,
                ]}
              >
                {restaurant.is_open ? "Open Now" : "Closed"}
              </Text>
            </View>
          </View>
        </View>

        {/* Search & Veg-only Controls */}
        <View style={styles.filterRow}>
          <View style={styles.searchBox}>
            <Search size={15} color={COLORS.textMuted} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search dishes..."
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
            {search.length > 0 && (
              <Pressable onPress={() => setSearch("")}>
                <X size={15} color={COLORS.textMuted} />
              </Pressable>
            )}
          </View>
          <View style={styles.vegToggle}>
            <Text style={styles.vegLabel}>Veg</Text>
            <Switch
              value={vegOnly}
              onValueChange={setVegOnly}
              trackColor={{ false: COLORS.inputBorder, true: "#16A34A" }}
              thumbColor={COLORS.white}
            />
          </View>
        </View>

        {/* Category-grouped Menu */}
        {groupedCategories.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.mutedText}>
              No dishes match your current filter.
            </Text>
          </View>
        ) : (
          groupedCategories.map(([category, items]) => (
            <View key={category} style={styles.categorySection}>
              <Text style={styles.categoryTitle}>
                {category} ({items.length})
              </Text>
              {items.map((item) => {
                const qty =
                  cartRestaurant?.id === restaurant.id
                    ? getItemQty(item.id)
                    : 0;
                const disabled = !item.is_available || !restaurant.is_open;

                return (
                  <View
                    key={item.id}
                    style={[
                      styles.itemCard,
                      !item.is_available && styles.itemCardDisabled,
                    ]}
                  >
                    <View style={styles.itemInfo}>
                      <View style={styles.itemTitleRow}>
                        <View
                          style={[
                            styles.dietDot,
                            {
                              borderColor: item.is_veg ? "#16A34A" : "#DC2626",
                            },
                          ]}
                        >
                          <View
                            style={[
                              styles.dietDotInner,
                              {
                                backgroundColor: item.is_veg
                                  ? "#16A34A"
                                  : "#DC2626",
                              },
                            ]}
                          />
                        </View>
                        <Text style={styles.itemName}>{item.name}</Text>
                      </View>
                      <Text style={styles.itemPrice}>
                        {formatINR(item.display_price_paise ?? item.dine_in_price_paise)}
                      </Text>
                    </View>

                    {!item.is_available ? (
                      <View style={styles.outOfStockBadge}>
                        <Text style={styles.outOfStockText}>Out of Stock</Text>
                      </View>
                    ) : qty === 0 ? (
                      <Pressable
                        disabled={disabled}
                        onPress={() =>
                          addItem(
                            {
                              id: restaurant.id,
                              name: restaurant.name,
                              area: restaurant.area,
                            },
                            {
                              menu_item_id: item.id,
                              name: item.name,
                              category: item.category,
                              is_veg: item.is_veg,
                              dine_in_price_paise:
                                item.display_price_paise ?? item.dine_in_price_paise,
                            }
                          )
                        }
                        style={[
                          styles.addBtn,
                          disabled && styles.btnDisabled,
                        ]}
                      >
                        <Text style={styles.addBtnText}>ADD</Text>
                      </Pressable>
                    ) : (
                      <View style={styles.stepper}>
                        <Pressable
                          onPress={() => updateQty(item.id, qty - 1)}
                          style={styles.stepperBtn}
                        >
                          <Minus size={14} color={COLORS.white} />
                        </Pressable>
                        <Text style={styles.stepperQty}>{qty}</Text>
                        <Pressable
                          onPress={() => updateQty(item.id, qty + 1)}
                          style={styles.stepperBtn}
                        >
                          <Plus size={14} color={COLORS.white} />
                        </Pressable>
                      </View>
                    )}
                  </View>
                );
              })}
            </View>
          ))
        )}
      </ScrollView>

      {/* Sticky Bottom Cart Bar */}
      {itemCount > 0 && (
        <View style={styles.stickyFooter}>
          <Pressable
            onPress={() => router.push("/(customer)/checkout")}
            style={styles.viewCartBtn}
          >
            <View style={styles.viewCartLeft}>
              <ShoppingBag size={18} color={COLORS.white} />
              <Text style={styles.viewCartText}>
                View Cart • {itemCount} {itemCount === 1 ? "item" : "items"} •{" "}
                {formatINR(estimatedSubtotalPaise)}
              </Text>
            </View>
            <Text style={styles.viewCartArrow}>→</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  centerState: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  content: {
    padding: 16,
    gap: 14,
    paddingBottom: 24,
  },
  contentWithStickyBar: {
    paddingBottom: 92,
  },
  headerCard: {
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    padding: 16,
    gap: 6,
  },
  verifiedPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  verifiedPillText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "700",
  },
  restName: {
    color: COLORS.white,
    fontSize: 20,
    fontWeight: "800",
  },
  restAddress: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 12,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 4,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  metaText: {
    color: COLORS.accentLight,
    fontSize: 12,
    fontWeight: "600",
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  statusOpen: {
    backgroundColor: "rgba(13,148,136,0.28)",
  },
  statusClosed: {
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  statusText: {
    fontSize: 11,
    fontWeight: "700",
  },
  statusTextOpen: {
    color: COLORS.accentLight,
  },
  statusTextClosed: {
    color: COLORS.white,
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  searchBox: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    paddingHorizontal: 10,
    height: 42,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: COLORS.text,
  },
  vegToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    height: 42,
  },
  vegLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#15803D",
  },
  categorySection: {
    gap: 8,
  },
  categoryTitle: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "800",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  itemCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 13,
  },
  itemCardDisabled: {
    opacity: 0.6,
  },
  itemInfo: {
    flex: 1,
    gap: 4,
  },
  itemTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dietDot: {
    width: 14,
    height: 14,
    borderWidth: 1.5,
    borderRadius: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  dietDotInner: {
    width: 6,
    height: 6,
    borderRadius: 99,
  },
  itemName: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  itemPrice: {
    color: COLORS.text,
    fontSize: 13,
    fontWeight: "800",
    marginLeft: 22,
  },
  outOfStockBadge: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceSubtle,
  },
  outOfStockText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "700",
  },
  addBtn: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  btnDisabled: {
    opacity: 0.45,
  },
  addBtnText: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "800",
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  stepperBtn: {
    padding: 4,
  },
  stepperQty: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
    minWidth: 16,
    textAlign: "center",
  },
  emptyCard: {
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: "center",
  },
  mutedText: {
    color: COLORS.textMuted,
    fontSize: 13,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
  },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
  },
  retryBtnText: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "700",
  },
  stickyFooter: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: COLORS.white,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    padding: 12,
  },
  viewCartBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  viewCartLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  viewCartText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
  viewCartArrow: {
    color: COLORS.white,
    fontSize: 16,
    fontWeight: "800",
  },
});
