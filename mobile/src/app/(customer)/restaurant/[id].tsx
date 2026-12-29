import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  Clock,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Star,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { z } from "zod";

import { VegNonVegIcon } from "@/components/VegNonVegIcon";
import { useCart } from "@/context/CartContext";
import { apiGet } from "@/lib/api";
import {
  getDishVisualMeta,
  getRestaurantVisualMeta,
} from "@/lib/food-catalog";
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
  const { id, under99: under99Param } = useLocalSearchParams<{
    id: string;
    under99?: string;
  }>();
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
  const [dietFilter, setDietFilter] = useState<"all" | "veg" | "nonveg">("all");
  const [under99Only, setUnder99Only] = useState(under99Param === "1");
  const [search, setSearch] = useState("");

  useEffect(() => {
    setUnder99Only(under99Param === "1");
  }, [under99Param]);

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

  const hasNonVeg = useMemo(
    () => (payload?.menu_items ?? []).some((i) => !i.is_veg),
    [payload?.menu_items]
  );

  const categories = useMemo(
    () =>
      [...new Set((payload?.menu_items ?? []).map((i) => i.category))],
    [payload?.menu_items]
  );

  const groupedCategories = useMemo(() => {
    const items = payload?.menu_items ?? [];
    const q = search.trim().toLowerCase();

    const filtered = items.filter((item) => {
      const price = item.display_price_paise ?? item.dine_in_price_paise;
      if (dietFilter === "veg" && !item.is_veg) return false;
      if (dietFilter === "nonveg" && item.is_veg) return false;
      if (under99Only && price > 9900) return false;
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
  }, [payload?.menu_items, search, dietFilter, under99Only]);

  if (loading) {
    return (
      <SafeAreaView style={styles.centerState} edges={["left", "right", "bottom"]}>
        <ActivityIndicator size="large" color={COLORS.accent} />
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
  const visual = getRestaurantVisualMeta({
    id: restaurant.id,
    name: restaurant.name,
    categories,
  });
  const etaMin = Math.max(15, restaurant.avg_prep_mins);
  const etaMax = etaMin + 10;

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right", "bottom"]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          itemCount > 0 && styles.contentWithStickyBar,
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* Compact White Restaurant Header Card (matches web RestaurantMenuView) */}
        <View style={styles.headerCard}>
          <View style={styles.headerTopRow}>
            <View style={styles.flex}>
              <Text style={styles.restName}>{restaurant.name}</Text>
              <Text style={styles.cuisinesText}>{visual.cuisines}</Text>
              <View style={styles.metaRow}>
                <Clock size={12} color={COLORS.textMuted} />
                <Text style={styles.metaText}>
                  {restaurant.area} • {etaMin}-{etaMax} mins
                </Text>
              </View>
            </View>
            <View style={styles.ratingBox}>
              <View style={styles.ratingTop}>
                <Text style={styles.ratingValue}>{visual.rating}</Text>
                <Star size={11} color={COLORS.white} fill={COLORS.white} />
              </View>
              <Text style={styles.ratingCount}>{visual.ratingCount}</Text>
            </View>
          </View>

          <View style={styles.pillRow}>
            <View style={styles.greenPill}>
              <Text style={styles.greenPillText}>
                Exact Restaurant Menu Prices
              </Text>
            </View>
            <View style={styles.pinkPill}>
              <Text style={styles.pinkPillText}>₹0 Platform Fee</Text>
            </View>
            {!restaurant.is_open ? (
              <View style={styles.closedPill}>
                <Text style={styles.closedPillText}>Currently Closed</Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* Search & Filter Pills */}
        <View style={styles.searchBox}>
          <Search size={15} color={COLORS.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search in menu..."
            placeholderTextColor={COLORS.textSubtle}
            style={styles.searchInput}
          />
          {search.length > 0 && (
            <Pressable onPress={() => setSearch("")}>
              <X size={15} color={COLORS.textMuted} />
            </Pressable>
          )}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterPillsRow}
        >
          <Pressable
            onPress={() =>
              setDietFilter((prev) => (prev === "veg" ? "all" : "veg"))
            }
            style={[
              styles.filterPill,
              dietFilter === "veg" && styles.filterPillVegActive,
            ]}
          >
            <VegNonVegIcon isVeg size={13} />
            <Text
              style={[
                styles.filterPillText,
                dietFilter === "veg" && styles.filterPillTextWhite,
              ]}
            >
              Veg
            </Text>
          </Pressable>

          {hasNonVeg ? (
            <Pressable
              onPress={() =>
                setDietFilter((prev) => (prev === "nonveg" ? "all" : "nonveg"))
              }
              style={[
                styles.filterPill,
                dietFilter === "nonveg" && styles.filterPillNonVegActive,
              ]}
            >
              <VegNonVegIcon isVeg={false} size={13} />
              <Text
                style={[
                  styles.filterPillText,
                  dietFilter === "nonveg" && styles.filterPillTextWhite,
                ]}
              >
                Non-Veg
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => setUnder99Only((prev) => !prev)}
            style={[
              styles.filterPill,
              under99Only && styles.filterPillPinkActive,
            ]}
          >
            <Text
              style={[
                styles.filterPillText,
                under99Only && styles.filterPillTextWhite,
              ]}
            >
              Under ₹99
            </Text>
          </Pressable>
        </ScrollView>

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
                const pricePaise =
                  item.display_price_paise ?? item.dine_in_price_paise;
                const disabled = !item.is_available || !restaurant.is_open;
                const dishVisual = getDishVisualMeta(item);

                return (
                  <View
                    key={item.id}
                    style={[
                      styles.itemCard,
                      !item.is_available && styles.itemCardDisabled,
                    ]}
                  >
                    <View style={styles.itemInfo}>
                      <View style={styles.itemBadgeLine}>
                        <VegNonVegIcon isVeg={item.is_veg} size={14} />
                        {dishVisual.isBestseller ? (
                          <View style={styles.bestsellerRow}>
                            <Star
                              size={11}
                              color={COLORS.amber}
                              fill={COLORS.amber}
                            />
                            <Text style={styles.bestsellerText}>
                              Bestseller
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.itemName}>{item.name}</Text>
                      <Text style={styles.itemPrice}>
                        {formatINR(pricePaise)}
                      </Text>
                      <Text style={styles.itemDesc} numberOfLines={2}>
                        {dishVisual.description}
                      </Text>
                    </View>

                    {/* Right Column: Dish Image + Overlapping ADD / Stepper / Sold Out */}
                    <View style={styles.dishImgCol}>
                      <Image
                        source={dishVisual.source}
                        style={[
                          styles.dishImg,
                          !item.is_available && styles.dishImgSoldOut,
                        ]}
                        resizeMode="cover"
                      />
                      <View style={styles.addBtnWrap}>
                        {!item.is_available ? (
                          <View style={styles.soldOutBadge}>
                            <Text style={styles.soldOutText}>Sold Out</Text>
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
                                  dine_in_price_paise: pricePaise,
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
                              <Minus size={13} color={COLORS.white} />
                            </Pressable>
                            <Text style={styles.stepperQty}>{qty}</Text>
                            <Pressable
                              onPress={() => updateQty(item.id, qty + 1)}
                              style={styles.stepperBtn}
                            >
                              <Plus size={13} color={COLORS.white} />
                            </Pressable>
                          </View>
                        )}
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          ))
        )}
      </ScrollView>

      {/* Sticky Bottom Cart Bar (Emerald #00A859 matching web) */}
      {itemCount > 0 && cartRestaurant && (
        <View style={styles.stickyFooter}>
          <Pressable
            onPress={() => router.push("/(customer)/checkout")}
            style={styles.viewCartBtn}
          >
            <View style={styles.viewCartLeft}>
              <ShoppingBag size={18} color={COLORS.white} />
              <View>
                <Text style={styles.viewCartText}>
                  {itemCount} {itemCount === 1 ? "item" : "items"} |{" "}
                  {formatINR(estimatedSubtotalPaise)}
                </Text>
                <Text style={styles.viewCartSub} numberOfLines={1}>
                  {cartRestaurant.name}
                </Text>
              </View>
            </View>
            <Text style={styles.viewCartArrow}>View Cart →</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  flex: { flex: 1 },
  centerState: {
    flex: 1,
    backgroundColor: COLORS.background,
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
    paddingBottom: 98,
  },
  headerCard: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  headerTopRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  restName: {
    color: COLORS.text,
    fontSize: 19,
    fontWeight: "800",
  },
  cuisinesText: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 4,
  },
  metaText: {
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "700",
  },
  ratingBox: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: "hidden",
    minWidth: 56,
    alignItems: "center",
  },
  ratingTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    backgroundColor: COLORS.success,
    width: "100%",
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  ratingValue: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  ratingCount: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: "700",
    paddingVertical: 3,
    paddingHorizontal: 6,
    fontVariant: ["tabular-nums"],
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 10,
  },
  greenPill: {
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  greenPillText: {
    color: COLORS.accentDark,
    fontSize: 10,
    fontWeight: "800",
  },
  pinkPill: {
    backgroundColor: COLORS.pinkSoft,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  pinkPillText: {
    color: COLORS.pink,
    fontSize: 10,
    fontWeight: "800",
  },
  closedPill: {
    backgroundColor: COLORS.dangerSoft,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  closedPillText: {
    color: COLORS.danger,
    fontSize: 10,
    fontWeight: "800",
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    height: 42,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: COLORS.text,
  },
  filterPillsRow: {
    gap: 8,
  },
  filterPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
  },
  filterPillVegActive: {
    backgroundColor: COLORS.veg,
    borderColor: COLORS.veg,
  },
  filterPillNonVegActive: {
    backgroundColor: COLORS.danger,
    borderColor: COLORS.danger,
  },
  filterPillPinkActive: {
    backgroundColor: COLORS.pink,
    borderColor: COLORS.pink,
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.text,
  },
  filterPillTextWhite: {
    color: COLORS.white,
  },
  categorySection: {
    gap: 10,
    marginTop: 4,
  },
  categoryTitle: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: "800",
  },
  itemCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingVertical: 14,
  },
  itemCardDisabled: {
    opacity: 0.65,
  },
  itemInfo: {
    flex: 1,
    gap: 4,
  },
  itemBadgeLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  bestsellerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  bestsellerText: {
    fontSize: 10,
    fontWeight: "800",
    color: COLORS.amber,
  },
  itemName: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: "800",
  },
  itemPrice: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  itemDesc: {
    color: COLORS.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  dishImgCol: {
    width: 108,
    alignItems: "center",
    paddingBottom: 14,
  },
  dishImg: {
    width: 108,
    height: 104,
    borderRadius: 16,
    backgroundColor: COLORS.surfaceSubtle,
  },
  dishImgSoldOut: {
    opacity: 0.45,
  },
  addBtnWrap: {
    position: "absolute",
    bottom: 0,
    left: 10,
    right: 10,
    alignItems: "center",
  },
  soldOutBadge: {
    width: "100%",
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.white,
    alignItems: "center",
    boxShadow: "0 2px 8px rgba(17, 24, 39, 0.06)",
  },
  soldOutText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "800",
  },
  addBtn: {
    width: "100%",
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#E5E7EB",
    backgroundColor: COLORS.white,
    alignItems: "center",
    boxShadow: "0 2px 8px rgba(17, 24, 39, 0.10)",
  },
  btnDisabled: {
    opacity: 0.5,
  },
  addBtnText: {
    color: COLORS.accent,
    fontSize: 13,
    fontWeight: "900",
  },
  stepper: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: COLORS.accent,
    borderRadius: 9,
    paddingHorizontal: 6,
    paddingVertical: 6,
    boxShadow: "0 2px 8px rgba(0, 168, 89, 0.28)",
  },
  stepperBtn: {
    padding: 3,
  },
  stepperQty: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  emptyCard: {
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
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
    left: 12,
    right: 12,
    bottom: 10,
  },
  viewCartBtn: {
    backgroundColor: COLORS.accent,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    boxShadow: "0 8px 24px rgba(0, 168, 89, 0.28)",
  },
  viewCartLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  viewCartText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  viewCartSub: {
    color: COLORS.accentLight,
    fontSize: 11,
    fontWeight: "600",
  },
  viewCartArrow: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
});
