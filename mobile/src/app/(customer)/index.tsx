import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import {
  BadgePercent,
  ChevronRight,
  Clock,
  Crosshair,
  MapPin,
  Search,
  ShoppingBag,
  UtensilsCrossed,
  X,
} from "lucide-react-native";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { z } from "zod";

import {
  PILOT_LOCATION_PRESETS,
  useCart,
} from "@/context/CartContext";
import { apiGet } from "@/lib/api";
import { formatINR } from "@/lib/money";
import { COLORS } from "@/lib/theme";

const publicRestaurantsSchema = z.object({
  restaurants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      area: z.string(),
      address: z.string(),
      lat: z.number(),
      lng: z.number(),
      is_open: z.boolean(),
      avg_prep_mins: z.number(),
      distance_meters: z.number(),
      verified_dine_in: z.literal(true),
      menu_item_count: z.number(),
    })
  ),
});

type PublicRestaurant = z.infer<
  typeof publicRestaurantsSchema
>["restaurants"][number];

function formatDistanceKm(meters: number): string {
  if (meters < 1000) {
    return `${meters} m`;
  }
  return `${(meters / 1000).toFixed(2)} km`;
}

export default function CustomerHomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    deliveryLocation,
    setDeliveryLocation,
    useCurrentGpsLocation,
    gpsLoading,
    itemCount,
    estimatedSubtotalPaise,
    restaurant: cartRestaurant,
  } = useCart();

  const [restaurants, setRestaurants] = useState<PublicRestaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [locationModalVisible, setLocationModalVisible] = useState(false);

  const loadRestaurants = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await apiGet(
          `/api/restaurants?lat=${encodeURIComponent(String(deliveryLocation.lat))}&lng=${encodeURIComponent(String(deliveryLocation.lng))}`,
          { schema: publicRestaurantsSchema }
        );
        setRestaurants(res.restaurants);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not load nearby restaurants."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [deliveryLocation.lat, deliveryLocation.lng]
  );

  useEffect(() => {
    void loadRestaurants(false);
  }, [loadRestaurants]);

  const filteredRestaurants = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return restaurants;
    return restaurants.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.area.toLowerCase().includes(q) ||
        r.address.toLowerCase().includes(q)
    );
  }, [restaurants, search]);

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          itemCount > 0 && styles.contentWithCartBar,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              void loadRestaurants(true);
            }}
            colors={[COLORS.accent]}
            tintColor={COLORS.accent}
          />
        }
      >
        {/* Top Location Bar */}
        <Pressable
          onPress={() => setLocationModalVisible(true)}
          style={styles.locationBar}
        >
          <View style={styles.locationIcon}>
            <MapPin size={18} color={COLORS.accent} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.locationLabel}>{deliveryLocation.label}</Text>
            <Text style={styles.locationAddress} numberOfLines={1}>
              {deliveryLocation.building_street ||
                deliveryLocation.area_locality ||
                deliveryLocation.city ||
                "Set exact doorstep address"}
            </Text>
          </View>
          <Text style={styles.changeLink}>Change</Text>
        </Pressable>

        {/* Search Input */}
        <View style={styles.searchBox}>
          <Search size={16} color={COLORS.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search restaurants or area..."
            placeholderTextColor={COLORS.textMuted}
            style={styles.searchInput}
          />
          {search.length > 0 && (
            <Pressable onPress={() => setSearch("")}>
              <X size={16} color={COLORS.textMuted} />
            </Pressable>
          )}
        </View>

        {/* Value Banner */}
        <View style={styles.navyBanner}>
          <View style={styles.badgePill}>
            <BadgePercent size={13} color={COLORS.white} />
            <Text style={styles.badgePillText}>
              Verified Dine-In Prices • ₹0 Markup
            </Text>
          </View>
          <Text style={styles.bannerTitle}>Direct from Local Kitchens</Text>
          <Text style={styles.bannerBody}>
            Every price is locked server-side from the restaurant&apos;s dine-in
            menu inside the 2.5 km Vijayawada pilot zone.
          </Text>
        </View>

        {/* Section Heading */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>
            Nearby Kitchens ({filteredRestaurants.length})
          </Text>
        </View>

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable
              onPress={() => {
                void loadRestaurants(false);
              }}
              style={styles.retryBtn}
            >
              <Text style={styles.retryBtnText}>Retry</Text>
            </Pressable>
          </View>
        )}

        {loading ? (
          <View style={styles.skeletonList}>
            {[1, 2, 3].map((k) => (
              <View key={k} style={styles.skeletonCard}>
                <View style={styles.skeletonLineWide} />
                <View style={styles.skeletonLineShort} />
                <View style={styles.skeletonLineMid} />
              </View>
            ))}
          </View>
        ) : filteredRestaurants.length === 0 ? (
          <View style={styles.emptyCard}>
            <UtensilsCrossed size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>
              {search.trim().length > 0
                ? "No matching kitchens found"
                : "Kitchens launching soon in your area"}
            </Text>
            <Text style={styles.emptySubtitle}>
              {search.trim().length > 0
                ? "Try clearing your search or switching to another Vijayawada neighborhood."
                : "We're onboarding local Vijayawada restaurants at exact dine-in prices. Pull down to refresh or check back shortly."}
            </Text>
          </View>
        ) : (
          <View style={styles.cardList}>
            {filteredRestaurants.map((rest) => (
              <Pressable
                key={rest.id}
                onPress={() =>
                  router.push({
                    pathname: "/(customer)/restaurant/[id]",
                    params: { id: rest.id },
                  })
                }
                style={({ pressed }) => [
                  styles.restaurantCard,
                  pressed && styles.cardPressed,
                ]}
              >
                <View style={styles.cardTopRow}>
                  <View style={styles.verifiedBadge}>
                    <BadgePercent size={12} color={COLORS.accent} />
                    <Text style={styles.verifiedBadgeText}>
                      Verified Dine-In Price • ₹0 Markup
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.statusBadge,
                      rest.is_open ? styles.statusOpen : styles.statusClosed,
                    ]}
                  >
                    <Text
                      style={[
                        styles.statusText,
                        rest.is_open
                          ? styles.statusTextOpen
                          : styles.statusTextClosed,
                      ]}
                    >
                      {rest.is_open ? "Open" : "Closed"}
                    </Text>
                  </View>
                </View>

                <View style={styles.cardBodyRow}>
                  <View style={styles.flex}>
                    <Text style={styles.restName}>{rest.name}</Text>
                    <Text style={styles.restArea}>{rest.area}</Text>
                  </View>
                  <ChevronRight size={20} color={COLORS.textMuted} />
                </View>

                <View style={styles.metaRow}>
                  <View style={styles.metaItem}>
                    <MapPin size={13} color={COLORS.accent} />
                    <Text style={styles.metaText}>
                      {formatDistanceKm(rest.distance_meters)}
                    </Text>
                  </View>
                  <View style={styles.metaItem}>
                    <Clock size={13} color={COLORS.primary} />
                    <Text style={styles.metaText}>
                      ~{rest.avg_prep_mins} mins
                    </Text>
                  </View>
                  <View style={styles.metaItem}>
                    <UtensilsCrossed size={13} color={COLORS.textMuted} />
                    <Text style={styles.metaText}>
                      {rest.menu_item_count} dishes
                    </Text>
                  </View>
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Floating Cart Bar */}
      {itemCount > 0 && cartRestaurant && (
        <View style={styles.cartBarContainer}>
          <Pressable
            onPress={() => router.push("/(customer)/checkout")}
            style={styles.cartBar}
          >
            <View style={styles.cartBarLeft}>
              <ShoppingBag size={18} color={COLORS.white} />
              <View>
                <Text style={styles.cartBarTitle}>
                  {itemCount} {itemCount === 1 ? "item" : "items"} •{" "}
                  {formatINR(estimatedSubtotalPaise)}
                </Text>
                <Text style={styles.cartBarSub} numberOfLines={1}>
                  {cartRestaurant.name}
                </Text>
              </View>
            </View>
            <Text style={styles.cartBarCta}>View Cart →</Text>
          </Pressable>
        </View>
      )}

      {/* Location Picker Modal */}
      <Modal
        visible={locationModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setLocationModalVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              { paddingBottom: Math.max(insets.bottom + 16, 32) },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Delivery Location</Text>
              <Pressable onPress={() => setLocationModalVisible(false)}>
                <X size={20} color={COLORS.primary} />
              </Pressable>
            </View>

            <Pressable
              disabled={gpsLoading}
              onPress={() => {
                void (async () => {
                  const ok = await useCurrentGpsLocation();
                  if (ok) {
                    setLocationModalVisible(false);
                  }
                })();
              }}
              style={styles.gpsBtn}
            >
              {gpsLoading ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <>
                  <Crosshair size={16} color={COLORS.white} />
                  <Text style={styles.gpsBtnText}>Use Current GPS</Text>
                </>
              )}
            </Pressable>

            <Text style={styles.presetHeading}>Vijayawada Pilot Presets</Text>
            <View style={styles.presetList}>
              {PILOT_LOCATION_PRESETS.map((preset) => {
                const active = deliveryLocation.label === preset.label;
                return (
                  <Pressable
                    key={preset.label}
                    onPress={() => {
                      setDeliveryLocation(preset);
                      setLocationModalVisible(false);
                    }}
                    style={[
                      styles.presetItem,
                      active && styles.presetItemActive,
                    ]}
                  >
                    <MapPin
                      size={16}
                      color={active ? COLORS.accent : COLORS.textMuted}
                    />
                    <View style={styles.flex}>
                      <Text style={styles.presetLabel}>{preset.label}</Text>
                      <Text style={styles.presetAddress}>
                        {preset.area_locality}, {preset.city}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  flex: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 24,
  },
  contentWithCartBar: {
    paddingBottom: 92,
  },
  locationBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
  },
  locationIcon: {
    width: 34,
    height: 34,
    borderRadius: 9,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  locationLabel: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  locationAddress: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  changeLink: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "700",
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.inputBorder,
    paddingHorizontal: 12,
    height: 44,
  },
  searchInput: {
    flex: 1,
    color: COLORS.text,
    fontSize: 14,
  },
  navyBanner: {
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    padding: 16,
    gap: 6,
  },
  badgePill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: COLORS.accent,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgePillText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "700",
  },
  bannerTitle: {
    color: COLORS.white,
    fontSize: 18,
    fontWeight: "800",
  },
  bannerBody: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 12,
    lineHeight: 17,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 2,
  },
  sectionTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  errorBox: {
    backgroundColor: COLORS.dangerSoft,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.danger,
    padding: 12,
    gap: 8,
  },
  errorText: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: "600",
  },
  retryBtn: {
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: COLORS.danger,
  },
  retryBtnText: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "700",
  },
  skeletonList: {
    gap: 12,
  },
  skeletonCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 16,
    gap: 10,
  },
  skeletonLineWide: {
    height: 16,
    width: "70%",
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSubtle,
  },
  skeletonLineShort: {
    height: 12,
    width: "40%",
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSubtle,
  },
  skeletonLineMid: {
    height: 12,
    width: "55%",
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSubtle,
  },
  emptyCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 24,
    alignItems: "center",
    gap: 8,
  },
  emptyTitle: {
    color: COLORS.primary,
    fontSize: 15,
    fontWeight: "700",
  },
  emptySubtitle: {
    color: COLORS.textMuted,
    fontSize: 12,
    textAlign: "center",
    lineHeight: 18,
  },
  cardList: {
    gap: 12,
  },
  restaurantCard: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 14,
    gap: 10,
  },
  cardPressed: {
    borderColor: COLORS.accent,
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  verifiedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.accentSoft,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  verifiedBadgeText: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: "700",
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  statusOpen: {
    backgroundColor: COLORS.accentSoft,
  },
  statusClosed: {
    backgroundColor: COLORS.surfaceSubtle,
  },
  statusText: {
    fontSize: 10,
    fontWeight: "700",
  },
  statusTextOpen: {
    color: COLORS.accent,
  },
  statusTextClosed: {
    color: COLORS.textMuted,
  },
  cardBodyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  restName: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: "800",
  },
  restArea: {
    color: COLORS.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingTop: 8,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  metaText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: "600",
  },
  cartBarContainer: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 10,
  },
  cartBar: {
    backgroundColor: COLORS.primary,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cartBarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  cartBarTitle: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
  cartBarSub: {
    color: COLORS.accentLight,
    fontSize: 11,
  },
  cartBarCta: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    gap: 12,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalTitle: {
    color: COLORS.primary,
    fontSize: 17,
    fontWeight: "800",
  },
  gpsBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: COLORS.accent,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  gpsBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "700",
  },
  presetHeading: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 4,
  },
  presetList: {
    gap: 8,
  },
  presetItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
  },
  presetItemActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  presetLabel: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: "700",
  },
  presetAddress: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
});
