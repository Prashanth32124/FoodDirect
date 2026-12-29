import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "expo-router";
import {
  Clock,
  Crosshair,
  MapPin,
  MessageCircle,
  Search,
  ShoppingBag,
  Star,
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
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { z } from "zod";

import { CustomerFooter } from "@/components/CustomerFooter";
import { DraggablePinMap } from "@/components/DraggablePinMap";
import { HelpSupportModal } from "@/components/HelpSupportModal";
import { VegNonVegIcon } from "@/components/VegNonVegIcon";
import { WhatsAppVerifyModal } from "@/components/WhatsAppVerifyModal";
import { useAuth } from "@/context/AuthContext";
import {
  PILOT_LOCATION_PRESETS,
  useCart,
} from "@/context/CartContext";
import { apiGet } from "@/lib/api";
import {
  CRAVINGS,
  getRestaurantVisualMeta,
} from "@/lib/food-catalog";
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
      min_price_paise: z.number().int().nonnegative().nullable().optional(),
      is_pure_veg: z.boolean().optional(),
      categories: z.array(z.string()).optional(),
      dish_names: z.array(z.string()).optional(),
    })
  ),
});

type PublicRestaurant = z.infer<
  typeof publicRestaurantsSchema
>["restaurants"][number];

type FilterKey = "under99" | "menuPrice" | "zeroFee" | "pureVeg" | "fastDelivery";

function formatDistanceLabel(meters: number): string {
  if (meters < 1000) {
    return `${meters} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export default function CustomerHomeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, refreshMe } = useAuth();
  const {
    deliveryLocation,
    setDeliveryLocation,
    setPinCoordinates,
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
  const [selectedCravingId, setSelectedCravingId] = useState<string | null>(null);
  const [filters, setFilters] = useState<Record<FilterKey, boolean>>({
    under99: false,
    menuPrice: false,
    zeroFee: false,
    pureVeg: false,
    fastDelivery: false,
  });
  const [locationModalVisible, setLocationModalVisible] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);

  const toggleFilter = (key: FilterKey) => {
    setFilters((prev) => ({ ...prev, [key]: !prev[key] }));
  };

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

  // Only show cravings that match at least one loaded restaurant
  const availableCravings = useMemo(() => {
    if (restaurants.length === 0) return CRAVINGS;
    return CRAVINGS.filter((craving) =>
      restaurants.some((rest) => {
        const haystack = [
          rest.name,
          ...(rest.categories ?? []),
          ...(rest.dish_names ?? []),
        ]
          .join(" ")
          .toLowerCase();
        return craving.keywords.some((kw) => haystack.includes(kw));
      })
    );
  }, [restaurants]);

  const filteredRestaurants = useMemo(() => {
    const q = search.trim().toLowerCase();
    const isUnder99Query =
      q === "under 99" || q === "under ₹99" || q === "99";
    const activeCraving = selectedCravingId
      ? CRAVINGS.find((c) => c.id === selectedCravingId) ?? null
      : null;

    return restaurants.filter((r) => {
      const haystack = [
        r.name,
        r.area,
        r.address,
        ...(r.categories ?? []),
        ...(r.dish_names ?? []),
      ]
        .join(" ")
        .toLowerCase();

      if (q) {
        if (isUnder99Query) {
          if (typeof r.min_price_paise !== "number" || r.min_price_paise > 9900) {
            return false;
          }
        } else if (!haystack.includes(q)) {
          return false;
        }
      }

      if (activeCraving) {
        if (!activeCraving.keywords.some((kw) => haystack.includes(kw))) {
          return false;
        }
      }

      if (filters.under99) {
        if (typeof r.min_price_paise !== "number" || r.min_price_paise > 9900) {
          return false;
        }
      }

      if (filters.pureVeg && r.is_pure_veg !== true) {
        return false;
      }

      if (filters.fastDelivery && r.avg_prep_mins > 20) {
        return false;
      }

      return true;
    });
  }, [restaurants, search, selectedCravingId, filters]);

  const openCount = useMemo(
    () => filteredRestaurants.filter((r) => r.is_open).length,
    [filteredRestaurants]
  );

  const hasActiveFilters =
    Boolean(selectedCravingId) ||
    Object.values(filters).some(Boolean) ||
    search.trim().length > 0;

  return (
    <SafeAreaView style={styles.safeArea} edges={["left", "right"]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          itemCount > 0 && styles.contentWithCartBar,
        ]}
        keyboardShouldPersistTaps="handled"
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
        {/* Delivery Location Bar */}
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

        {/* Inline WhatsApp Verify Banner (matches web) */}
        {user && !user.phone_verified ? (
          <Pressable
            onPress={() => setVerifyOpen(true)}
            style={styles.verifyBanner}
          >
            <View style={styles.verifyIconBox}>
              <MessageCircle size={16} color="#128C7E" />
            </View>
            <View style={styles.flex}>
              <Text style={styles.verifyTitle}>
                Verify your WhatsApp number (Free)
              </Text>
              <Text style={styles.verifySub}>
                One-tap verification unlocks instant checkout &amp; order updates.
              </Text>
            </View>
            <View style={styles.verifyPill}>
              <Text style={styles.verifyPillText}>Verify</Text>
            </View>
          </Pressable>
        ) : null}

        {/* Search Input */}
        <View style={styles.searchBox}>
          <Search size={16} color={COLORS.textMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search 'Biryani', 'Dosa', 'Under ₹99'..."
            placeholderTextColor={COLORS.textSubtle}
            style={styles.searchInput}
          />
          {search.length > 0 && (
            <Pressable onPress={() => setSearch("")}>
              <X size={16} color={COLORS.textMuted} />
            </Pressable>
          )}
        </View>

        {/* Craving Carousel ("What's on your mind?") */}
        {availableCravings.length > 0 ? (
          <View style={styles.cravingSection}>
            <Text style={styles.cravingHeading}>What&apos;s on your mind?</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.cravingList}
            >
              {availableCravings.map((craving) => {
                const active = selectedCravingId === craving.id;
                return (
                  <Pressable
                    key={craving.id}
                    onPress={() =>
                      setSelectedCravingId(active ? null : craving.id)
                    }
                    style={styles.cravingItem}
                  >
                    <View
                      style={[
                        styles.cravingImgWrap,
                        active && styles.cravingImgWrapActive,
                      ]}
                    >
                      <Image
                        source={craving.image}
                        style={styles.cravingImg}
                        resizeMode="cover"
                      />
                    </View>
                    <Text
                      style={[
                        styles.cravingLabel,
                        active && styles.cravingLabelActive,
                      ]}
                      numberOfLines={1}
                    >
                      {craving.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {/* Filter Pills (matches web FilterPills.tsx) */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          <Pressable
            onPress={() => toggleFilter("under99")}
            style={[
              styles.filterPill,
              filters.under99 && styles.filterPillPinkActive,
            ]}
          >
            <Text
              style={[
                styles.filterPillText,
                filters.under99 && styles.filterPillTextWhite,
              ]}
            >
              Under ₹99
            </Text>
          </Pressable>
          <Pressable
            onPress={() => toggleFilter("menuPrice")}
            style={[
              styles.filterPill,
              filters.menuPrice && styles.filterPillGreenActive,
            ]}
          >
            <Text
              style={[
                styles.filterPillText,
                filters.menuPrice && styles.filterPillTextWhite,
              ]}
            >
              Menu Price Only
            </Text>
          </Pressable>
          <Pressable
            onPress={() => toggleFilter("zeroFee")}
            style={[
              styles.filterPill,
              filters.zeroFee && styles.filterPillGreenActive,
            ]}
          >
            <Text
              style={[
                styles.filterPillText,
                filters.zeroFee && styles.filterPillTextWhite,
              ]}
            >
              Zero Platform Fee
            </Text>
          </Pressable>
          <Pressable
            onPress={() => toggleFilter("pureVeg")}
            style={[
              styles.filterPill,
              filters.pureVeg && styles.filterPillVegActive,
            ]}
          >
            <VegNonVegIcon isVeg size={13} />
            <Text
              style={[
                styles.filterPillText,
                filters.pureVeg && styles.filterPillTextWhite,
              ]}
            >
              Pure Veg
            </Text>
          </Pressable>
          <Pressable
            onPress={() => toggleFilter("fastDelivery")}
            style={[
              styles.filterPill,
              filters.fastDelivery && styles.filterPillGreenActive,
            ]}
          >
            <Text
              style={[
                styles.filterPillText,
                filters.fastDelivery && styles.filterPillTextWhite,
              ]}
            >
              Fast Delivery
            </Text>
          </Pressable>
        </ScrollView>

        {/* Section Heading */}
        <View style={styles.sectionHeader}>
          <View style={styles.sectionTitleRow}>
            <Text style={styles.sectionTitle}>Restaurants near you</Text>
            <View style={styles.markupBadge}>
              <Text style={styles.markupBadgeText}>0% Markup</Text>
            </View>
          </View>
          <Text style={styles.openCountText}>{openCount} open</Text>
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
                <View style={styles.skeletonCover} />
                <View style={styles.skeletonLineWide} />
                <View style={styles.skeletonLineShort} />
              </View>
            ))}
          </View>
        ) : filteredRestaurants.length === 0 ? (
          <View style={styles.emptyCard}>
            <UtensilsCrossed size={24} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>
              {hasActiveFilters
                ? "No matching kitchens found"
                : "Kitchens launching soon in your area"}
            </Text>
            <Text style={styles.emptySubtitle}>
              {hasActiveFilters
                ? "Try clearing your search or filters to see all nearby Vijayawada restaurants."
                : "We're onboarding local Vijayawada restaurants at exact dine-in prices. Pull down to refresh or check back shortly."}
            </Text>
            {hasActiveFilters ? (
              <Pressable
                onPress={() => {
                  setSearch("");
                  setSelectedCravingId(null);
                  setFilters({
                    under99: false,
                    menuPrice: false,
                    zeroFee: false,
                    pureVeg: false,
                    fastDelivery: false,
                  });
                }}
                style={styles.clearFiltersBtn}
              >
                <Text style={styles.clearFiltersBtnText}>Clear all filters</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <View style={styles.cardList}>
            {filteredRestaurants.map((rest) => {
              const visual = getRestaurantVisualMeta(rest);
              const etaMin = Math.max(15, rest.avg_prep_mins);
              const etaMax = etaMin + 10;
              const hasUnder99 =
                typeof rest.min_price_paise === "number" &&
                rest.min_price_paise > 0 &&
                rest.min_price_paise <= 9900;

              return (
                <Pressable
                  key={rest.id}
                  onPress={() =>
                    router.push({
                      pathname: "/(customer)/restaurant/[id]",
                      params: {
                        id: rest.id,
                        under99: filters.under99 ? "1" : "0",
                      },
                    })
                  }
                  style={({ pressed }) => [
                    styles.restaurantCard,
                    pressed && styles.cardPressed,
                  ]}
                >
                  {/* Photo Cover with Overlays */}
                  <View style={styles.coverWrap}>
                    <Image
                      source={visual.coverImage}
                      style={[
                        styles.coverImg,
                        !rest.is_open && styles.coverImgClosed,
                      ]}
                      resizeMode="cover"
                    />
                    <View style={styles.coverDarkOverlay} />

                    {/* Top-left Status / Under ₹99 Pill */}
                    <View style={styles.coverTopRow}>
                      {!rest.is_open ? (
                        <View style={styles.closedBadge}>
                          <Text style={styles.closedBadgeText}>
                            Currently Closed
                          </Text>
                        </View>
                      ) : hasUnder99 ? (
                        <View style={styles.under99Badge}>
                          <Text style={styles.under99BadgeText}>Under ₹99</Text>
                        </View>
                      ) : (
                        <View />
                      )}
                      {rest.is_pure_veg ? (
                        <View style={styles.pureVegOverlay}>
                          <VegNonVegIcon isVeg size={12} />
                          <Text style={styles.pureVegOverlayText}>Pure Veg</Text>
                        </View>
                      ) : null}
                    </View>

                    {/* Bottom Overlay Copy */}
                    <View style={styles.coverBottom}>
                      <Text style={styles.overlayHeadline}>
                        {visual.overlayHeadline}
                      </Text>
                      {typeof rest.min_price_paise === "number" &&
                      rest.min_price_paise > 0 ? (
                        <Text style={styles.overlaySub}>
                          Items from {formatINR(rest.min_price_paise)}
                        </Text>
                      ) : null}
                    </View>
                  </View>

                  {/* Card Details */}
                  <View style={styles.cardDetails}>
                    <View style={styles.cardTitleRow}>
                      <Text style={styles.restName} numberOfLines={1}>
                        {rest.name}
                      </Text>
                      <View style={styles.ratingBadge}>
                        <Text style={styles.ratingText}>{visual.rating}</Text>
                        <Star size={10} color={COLORS.white} fill={COLORS.white} />
                      </View>
                    </View>
                    <View style={styles.cardMetaRow}>
                      <Clock size={12} color={COLORS.textMuted} />
                      <Text style={styles.cardMetaText} numberOfLines={1}>
                        {etaMin}-{etaMax} mins •{" "}
                        {formatDistanceLabel(rest.distance_meters)} •{" "}
                        {rest.area}
                      </Text>
                    </View>
                    <Text style={styles.cuisinesText} numberOfLines={1}>
                      {visual.cuisines}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        <CustomerFooter onOpenHelp={() => setHelpOpen(true)} />
      </ScrollView>

      {/* Floating Cart Bar (Emerald #00A859 matching web) */}
      {itemCount > 0 && cartRestaurant && (
        <View style={styles.cartBarContainer}>
          <Pressable
            onPress={() => router.push("/(customer)/checkout")}
            style={styles.cartBar}
          >
            <View style={styles.cartBarLeft}>
              <ShoppingBag size={18} color={COLORS.white} />
              <View style={styles.flex}>
                <Text style={styles.cartBarTitle}>
                  {itemCount} {itemCount === 1 ? "item" : "items"} |{" "}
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

      {/* Location Picker Modal with GPS, Presets & Draggable Pin Map */}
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
              { paddingBottom: Math.max(insets.bottom + 16, 28) },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Delivery Location</Text>
              <Pressable onPress={() => setLocationModalVisible(false)}>
                <X size={20} color={COLORS.primary} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.modalScroll}
              showsVerticalScrollIndicator={false}
            >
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

              <Text style={styles.presetHeading}>Drag Pin on Map</Text>
              <DraggablePinMap
                lat={deliveryLocation.lat}
                lng={deliveryLocation.lng}
                accuracyM={deliveryLocation.accuracy_m}
                locationSource={deliveryLocation.location_source}
                onPinChange={(nextLat, nextLng) => {
                  void setPinCoordinates(nextLat, nextLng, "MAP_PIN", null);
                }}
              />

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

              <Pressable
                onPress={() => setLocationModalVisible(false)}
                style={styles.confirmPinBtn}
              >
                <Text style={styles.confirmPinBtnText}>
                  Confirm Location ({deliveryLocation.label})
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      <HelpSupportModal visible={helpOpen} onClose={() => setHelpOpen(false)} />
      <WhatsAppVerifyModal
        visible={verifyOpen}
        triggerReason="profile"
        onClose={() => setVerifyOpen(false)}
        onVerified={async (phone) => {
          await refreshMe().catch(() => undefined);
          Alert.alert(
            "Phone Verified",
            `Phone verified (${phone}). Checkout is now unlocked!`
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  flex: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 14,
    paddingBottom: 28,
  },
  contentWithCartBar: {
    paddingBottom: 98,
  },
  locationBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  locationIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: COLORS.accentSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  locationLabel: {
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "800",
  },
  locationAddress: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  changeLink: {
    color: COLORS.accent,
    fontSize: 12,
    fontWeight: "800",
  },
  verifyBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: COLORS.accentSoft,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(0,168,89,0.28)",
    padding: 12,
  },
  verifyIconBox: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(37,211,102,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  verifyTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.text,
  },
  verifySub: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  verifyPill: {
    backgroundColor: COLORS.accent,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  verifyPillText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "800",
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    height: 46,
  },
  searchInput: {
    flex: 1,
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "500",
  },
  cravingSection: {
    gap: 10,
  },
  cravingHeading: {
    fontSize: 16,
    fontWeight: "800",
    color: COLORS.text,
  },
  cravingList: {
    gap: 14,
    paddingVertical: 2,
  },
  cravingItem: {
    alignItems: "center",
    gap: 6,
    width: 72,
  },
  cravingImgWrap: {
    width: 66,
    height: 66,
    borderRadius: 33,
    padding: 2,
    borderWidth: 2,
    borderColor: "transparent",
    overflow: "hidden",
  },
  cravingImgWrapActive: {
    borderColor: COLORS.accent,
  },
  cravingImg: {
    width: "100%",
    height: "100%",
    borderRadius: 30,
  },
  cravingLabel: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.textMuted,
  },
  cravingLabelActive: {
    color: COLORS.accentDark,
    fontWeight: "800",
  },
  filterRow: {
    gap: 8,
    paddingVertical: 2,
  },
  filterPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  filterPillPinkActive: {
    backgroundColor: COLORS.pink,
    borderColor: COLORS.pink,
  },
  filterPillGreenActive: {
    backgroundColor: COLORS.accent,
    borderColor: COLORS.accent,
  },
  filterPillVegActive: {
    backgroundColor: COLORS.veg,
    borderColor: COLORS.veg,
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.text,
  },
  filterPillTextWhite: {
    color: COLORS.white,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 2,
  },
  sectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sectionTitle: {
    color: COLORS.text,
    fontSize: 17,
    fontWeight: "800",
  },
  markupBadge: {
    backgroundColor: COLORS.pink,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  markupBadgeText: {
    color: COLORS.white,
    fontSize: 10,
    fontWeight: "800",
  },
  openCountText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.textMuted,
    fontVariant: ["tabular-nums"],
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
    gap: 14,
  },
  skeletonCard: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    gap: 10,
  },
  skeletonCover: {
    height: 150,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceSubtle,
  },
  skeletonLineWide: {
    height: 16,
    width: "70%",
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSubtle,
  },
  skeletonLineShort: {
    height: 12,
    width: "45%",
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSubtle,
  },
  emptyCard: {
    backgroundColor: COLORS.surfaceSubtle,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: COLORS.border,
    padding: 24,
    alignItems: "center",
    gap: 8,
  },
  emptyTitle: {
    color: COLORS.text,
    fontSize: 15,
    fontWeight: "800",
  },
  emptySubtitle: {
    color: COLORS.textMuted,
    fontSize: 12,
    textAlign: "center",
    lineHeight: 18,
  },
  clearFiltersBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: COLORS.primary,
  },
  clearFiltersBtnText: {
    color: COLORS.white,
    fontSize: 12,
    fontWeight: "800",
  },
  cardList: {
    gap: 18,
  },
  restaurantCard: {
    backgroundColor: COLORS.white,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: "hidden",
  },
  cardPressed: {
    opacity: 0.92,
  },
  coverWrap: {
    position: "relative",
    width: "100%",
    aspectRatio: 16 / 9.5,
    backgroundColor: COLORS.surfaceSubtle,
  },
  coverImg: {
    width: "100%",
    height: "100%",
  },
  coverImgClosed: {
    opacity: 0.45,
  },
  coverDarkOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: "52%",
    backgroundColor: "rgba(17,24,39,0.58)",
  },
  coverTopRow: {
    position: "absolute",
    top: 10,
    left: 10,
    right: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  closedBadge: {
    backgroundColor: "rgba(17,24,39,0.88)",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  closedBadgeText: {
    color: COLORS.white,
    fontSize: 10,
    fontWeight: "800",
  },
  under99Badge: {
    backgroundColor: COLORS.pink,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  under99BadgeText: {
    color: COLORS.white,
    fontSize: 10,
    fontWeight: "800",
  },
  pureVegOverlay: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: COLORS.white,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  pureVegOverlayText: {
    color: COLORS.veg,
    fontSize: 10,
    fontWeight: "800",
  },
  coverBottom: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 10,
    gap: 1,
  },
  overlayHeadline: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.4,
  },
  overlaySub: {
    color: "rgba(255,255,255,0.9)",
    fontSize: 11,
    fontWeight: "700",
  },
  cardDetails: {
    padding: 13,
    gap: 4,
  },
  cardTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  restName: {
    flex: 1,
    color: COLORS.text,
    fontSize: 16,
    fontWeight: "800",
  },
  ratingBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: COLORS.success,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 7,
  },
  ratingText: {
    color: COLORS.white,
    fontSize: 11,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  cardMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  cardMetaText: {
    flex: 1,
    color: COLORS.text,
    fontSize: 12,
    fontWeight: "700",
  },
  cuisinesText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: "500",
  },
  cartBarContainer: {
    position: "absolute",
    left: 12,
    right: 12,
    bottom: 10,
  },
  cartBar: {
    backgroundColor: COLORS.accent,
    borderRadius: 16,
    paddingHorizontal: 16,
    paddingVertical: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    boxShadow: "0 8px 24px rgba(0, 168, 89, 0.28)",
  },
  cartBarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
  },
  cartBarTitle: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  cartBarSub: {
    color: COLORS.accentLight,
    fontSize: 11,
    fontWeight: "600",
  },
  cartBarCta: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: "800",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(17,24,39,0.5)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    backgroundColor: COLORS.white,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 20,
    maxHeight: "88%",
    gap: 12,
  },
  modalScroll: {
    gap: 12,
    paddingBottom: 6,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalTitle: {
    color: COLORS.text,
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
    fontWeight: "800",
  },
  presetHeading: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: "800",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginTop: 2,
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
    color: COLORS.text,
    fontSize: 14,
    fontWeight: "800",
  },
  presetAddress: {
    color: COLORS.textMuted,
    fontSize: 11,
  },
  confirmPinBtn: {
    height: 46,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  confirmPinBtnText: {
    color: COLORS.white,
    fontSize: 14,
    fontWeight: "800",
  },
});
