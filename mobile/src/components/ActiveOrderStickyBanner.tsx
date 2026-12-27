import { useEffect, useRef } from "react";
import { useRouter } from "expo-router";
import { ArrowRight, BellRing, Phone } from "lucide-react-native";
import {
  Animated,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  type ActiveBannerOrder,
  type ActiveDriverLocation,
} from "@/context/ActiveOrderContext";

interface ActiveOrderStickyBannerProps {
  order: ActiveBannerOrder;
  driverLocation: ActiveDriverLocation | null;
}

const CITY_SPEED_MPS = 22_000 / 3_600;

function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getStageMeta(status: string): { label: string; progressPct: number } {
  switch (status) {
    case "PAID_ESCROW":
      return { label: "Order paid — awaiting kitchen", progressPct: 18 };
    case "CONFIRMED":
      return { label: "Preparing your food", progressPct: 36 };
    case "DRIVER_ASSIGNED":
      return { label: "Rider heading to restaurant", progressPct: 54 };
    case "DRIVER_AT_RESTAURANT":
      return { label: "Rider at restaurant", progressPct: 68 };
    case "QR_SCANNED_PAID":
      return { label: "Bill settled — picking up", progressPct: 78 };
    case "OUT_FOR_DELIVERY":
      return { label: "Out for delivery", progressPct: 88 };
    default:
      return { label: "Live order", progressPct: 50 };
  }
}

function formatEtaAndDistance(
  order: ActiveBannerOrder,
  driverLocation: ActiveDriverLocation | null
): string | null {
  const isPostPickup =
    order.status === "QR_SCANNED_PAID" || order.status === "OUT_FOR_DELIVERY";

  let distanceMeters: number | null = null;
  if (driverLocation && order.driver_id) {
    if (
      isPostPickup &&
      typeof order.delivery_lat === "number" &&
      typeof order.delivery_lng === "number"
    ) {
      distanceMeters = Math.round(
        haversineMeters(
          driverLocation.lat,
          driverLocation.lng,
          order.delivery_lat,
          order.delivery_lng
        ) * 1.25
      );
    } else if (
      !isPostPickup &&
      typeof order.restaurant?.lat === "number" &&
      typeof order.restaurant?.lng === "number"
    ) {
      distanceMeters = Math.round(
        haversineMeters(
          driverLocation.lat,
          driverLocation.lng,
          order.restaurant.lat,
          order.restaurant.lng
        ) * 1.25
      );
    }
  } else if (
    typeof order.distance_meters === "number" &&
    order.distance_meters > 0
  ) {
    distanceMeters = Math.round(order.distance_meters);
  }

  if (distanceMeters === null) return null;

  const etaMins = Math.max(1, Math.ceil(distanceMeters / CITY_SPEED_MPS / 60));
  const distText =
    distanceMeters < 100
      ? "< 0.1 km"
      : `${(distanceMeters / 1000).toFixed(1)} km`;
  const etaText = etaMins === 1 ? "1 min" : `${etaMins} mins`;
  return `${etaText} • ${distText}`;
}

function cleanTelNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const cleaned = phone.replace(/[^\d+]/g, "");
  return cleaned.replace(/\D/g, "").length >= 7 ? cleaned : null;
}

export function ActiveOrderStickyBanner({
  order,
  driverLocation,
}: ActiveOrderStickyBannerProps) {
  const router = useRouter();
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 0.35,
          duration: 750,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 750,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulseAnim]);

  const hasArrived = Boolean(order.driver_arrived_at);
  const telNumber = cleanTelNumber(order.driver_phone);
  const stageMeta = getStageMeta(order.status);
  const etaText = formatEtaAndDistance(order, driverLocation);

  const openOrder = () => {
    router.push({
      pathname: "/(customer)/order/[id]",
      params: { id: order.id },
    });
  };

  const callRider = () => {
    if (!telNumber) return;
    void Linking.openURL(`tel:${telNumber}`);
  };

  if (hasArrived) {
    return (
      <Pressable
        onPress={openOrder}
        style={({ pressed }) => [
          styles.arrivedContainer,
          pressed && styles.pressed,
        ]}
      >
        <View style={styles.row}>
          <View style={styles.arrivedIconCircle}>
            <BellRing size={16} color="#FFFFFF" />
          </View>
          <View style={styles.textWrap}>
            <Text style={styles.arrivedTitle} numberOfLines={1}>
              Rider has arrived!
              {order.delivery_otp ? ` • OTP: ${order.delivery_otp}` : ""}
            </Text>
            <Text style={styles.arrivedSub} numberOfLines={1}>
              {order.driver_name ? `${order.driver_name} • ` : ""}
              {order.restaurant?.name ?? order.order_code}
            </Text>
          </View>
          <View style={styles.actions}>
            {telNumber && (
              <Pressable
                onPress={(e) => {
                  e.stopPropagation();
                  callRider();
                }}
                style={styles.callRiderArrivedBtn}
              >
                <Phone size={12} color="#008F4C" />
                <Text style={styles.callRiderArrivedText}>Call Rider</Text>
              </Pressable>
            )}
            <View style={styles.trackArrivedBtn}>
              <Text style={styles.trackArrivedText}>Track</Text>
            </View>
          </View>
        </View>
        <View style={styles.arrivedProgressTrack}>
          <View style={styles.arrivedProgressFill} />
        </View>
      </Pressable>
    );
  }

  return (
    <Pressable
      onPress={openOrder}
      style={({ pressed }) => [styles.container, pressed && styles.pressed]}
    >
      <View style={styles.row}>
        <Animated.View style={[styles.liveDot, { opacity: pulseAnim }]} />
        <View style={styles.textWrap}>
          <Text style={styles.title} numberOfLines={1}>
            {stageMeta.label}
            {etaText ? (
              <Text style={styles.etaAccent}> • {etaText}</Text>
            ) : null}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {order.restaurant?.name ?? "Food Direct"} • {order.order_code}
          </Text>
        </View>
        <View style={styles.actions}>
          {telNumber && (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                callRider();
              }}
              style={styles.callBtn}
            >
              <Phone size={12} color="#FFFFFF" />
            </Pressable>
          )}
          <View style={styles.trackBtn}>
            <Text style={styles.trackText}>Track</Text>
            <ArrowRight size={11} color="#FFFFFF" />
          </View>
        </View>
      </View>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            { width: `${stageMeta.progressPct}%` },
          ]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: "#111827",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.12)",
  },
  arrivedContainer: {
    backgroundColor: "#00A859",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.22)",
  },
  pressed: {
    opacity: 0.92,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 9,
    gap: 10,
  },
  liveDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: "#00A859",
  },
  arrivedIconCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.2)",
    alignItems: "center",
    justifyContent: "center",
  },
  textWrap: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "800",
  },
  etaAccent: {
    color: "#6EE7B7",
    fontWeight: "700",
  },
  subtitle: {
    color: "rgba(255,255,255,0.72)",
    fontSize: 10.5,
    fontWeight: "500",
  },
  arrivedTitle: {
    color: "#FFFFFF",
    fontSize: 12.5,
    fontWeight: "900",
  },
  arrivedSub: {
    color: "rgba(255,255,255,0.92)",
    fontSize: 10.5,
    fontWeight: "600",
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  callBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  trackBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: "#00A859",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  trackText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
  callRiderArrivedBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  callRiderArrivedText: {
    color: "#008F4C",
    fontSize: 11,
    fontWeight: "800",
  },
  trackArrivedBtn: {
    backgroundColor: "rgba(255,255,255,0.2)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.45)",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  trackArrivedText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
  progressTrack: {
    height: 3,
    width: "100%",
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  progressFill: {
    height: 3,
    backgroundColor: "#00A859",
  },
  arrivedProgressTrack: {
    height: 3,
    width: "100%",
    backgroundColor: "rgba(255,255,255,0.25)",
  },
  arrivedProgressFill: {
    height: 3,
    width: "100%",
    backgroundColor: "#FFFFFF",
  },
});
