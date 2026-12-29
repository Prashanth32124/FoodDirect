import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import * as Location from "expo-location";
import { Alert } from "react-native";

import { apiGet } from "@/lib/api";
import {
  stripZoneLabels,
  type LocationSource,
} from "@/lib/delivery-address";

export interface DeliveryLocation {
  label: string;
  address: string;
  house_flat_no: string;
  building_street: string;
  landmark: string;
  area_locality: string;
  city: string;
  pincode: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  location_source: LocationSource;
  pin_mismatch_confirmed: boolean;
}

export const PILOT_LOCATION_PRESETS: DeliveryLocation[] = [
  {
    label: "Benz Circle",
    address: "",
    house_flat_no: "",
    building_street: "",
    landmark: "",
    area_locality: "Benz Circle",
    city: "Vijayawada",
    pincode: "520010",
    lat: 16.4971,
    lng: 80.656,
    accuracy_m: null,
    location_source: "MAP_PIN",
    pin_mismatch_confirmed: false,
  },
  {
    label: "Labbipet",
    address: "",
    house_flat_no: "",
    building_street: "",
    landmark: "",
    area_locality: "Labbipet",
    city: "Vijayawada",
    pincode: "520010",
    lat: 16.5018,
    lng: 80.6485,
    accuracy_m: null,
    location_source: "MAP_PIN",
    pin_mismatch_confirmed: false,
  },
  {
    label: "Patamata",
    address: "",
    house_flat_no: "",
    building_street: "",
    landmark: "",
    area_locality: "Patamata",
    city: "Vijayawada",
    pincode: "520010",
    lat: 16.4932,
    lng: 80.6625,
    accuracy_m: null,
    location_source: "MAP_PIN",
    pin_mismatch_confirmed: false,
  },
];

export interface CartRestaurant {
  id: string;
  name: string;
  area: string;
}

export interface CartItem {
  menu_item_id: string;
  name: string;
  category: string;
  is_veg: boolean;
  dine_in_price_paise: number;
  qty: number;
}

export type AddCartItemInput = Omit<CartItem, "qty">;

const MAX_ITEM_QTY = 50;

interface ReverseGeocodeResponse {
  house_number?: string;
  building?: string;
  road?: string;
  neighbourhood?: string;
  area?: string;
  city?: string;
  pincode?: string;
  postcode?: string;
}

interface CartContextValue {
  restaurant: CartRestaurant | null;
  items: CartItem[];
  itemCount: number;
  estimatedSubtotalPaise: number;
  deliveryLocation: DeliveryLocation;
  gpsLoading: boolean;
  addItem: (targetRestaurant: CartRestaurant, item: AddCartItemInput) => void;
  updateQty: (menuItemId: string, nextQty: number) => void;
  removeItem: (menuItemId: string) => void;
  clearCart: () => void;
  getItemQty: (menuItemId: string) => number;
  setDeliveryLocation: (location: DeliveryLocation) => void;
  updateDeliveryAddress: (address: string) => void;
  updateStructuredAddress: (
    patch: Partial<
      Pick<
        DeliveryLocation,
        | "house_flat_no"
        | "building_street"
        | "landmark"
        | "area_locality"
        | "city"
        | "pincode"
        | "pin_mismatch_confirmed"
      >
    >
  ) => void;
  setPinCoordinates: (
    lat: number,
    lng: number,
    source?: LocationSource,
    accuracyM?: number | null
  ) => Promise<void>;
  useCurrentGpsLocation: () => Promise<boolean>;
}

const CartContext = createContext<CartContextValue | null>(null);

function isBareCityName(val: string | undefined | null, city?: string | null): boolean {
  const clean = stripZoneLabels(val).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!clean) return false;
  const cleanCity = stripZoneLabels(city).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (cleanCity && clean === cleanCity) return true;
  return clean === "vijayawada" || clean === "hyderabad" || clean === "chennai" || clean === "bengaluru" || clean === "bangalore" || clean === "guntur";
}

async function fetchReverseGeocode(
  lat: number,
  lng: number
): Promise<ReverseGeocodeResponse | null> {
  try {
    return await apiGet<ReverseGeocodeResponse>(
      `/api/geocode/reverse?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`
    );
  } catch {
    return null;
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [restaurant, setRestaurant] = useState<CartRestaurant | null>(null);
  const [items, setItems] = useState<CartItem[]>([]);
  const [deliveryLocation, setDeliveryLocationState] = useState<DeliveryLocation>(
    PILOT_LOCATION_PRESETS[0]
  );
  const [gpsLoading, setGpsLoading] = useState(false);

  const commitAddItem = useCallback(
    (targetRestaurant: CartRestaurant, item: AddCartItemInput, replace: boolean) => {
      if (replace) {
        setRestaurant(targetRestaurant);
        setItems([{ ...item, qty: 1 }]);
        return;
      }

      setRestaurant((prev) => prev ?? targetRestaurant);
      setItems((prev) => {
        const existing = prev.find((i) => i.menu_item_id === item.menu_item_id);
        if (existing) {
          return prev.map((i) =>
            i.menu_item_id === item.menu_item_id
              ? { ...i, qty: Math.min(MAX_ITEM_QTY, i.qty + 1) }
              : i
          );
        }
        return [...prev, { ...item, qty: 1 }];
      });
    },
    []
  );

  const addItem = useCallback(
    (targetRestaurant: CartRestaurant, item: AddCartItemInput) => {
      if (restaurant && items.length > 0 && restaurant.id !== targetRestaurant.id) {
        Alert.alert(
          "Replace cart items?",
          `Your cart has items from ${restaurant.name}. Clear it to add ${item.name} from ${targetRestaurant.name}?`,
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Replace Cart",
              style: "destructive",
              onPress: () => commitAddItem(targetRestaurant, item, true),
            },
          ]
        );
        return;
      }

      commitAddItem(targetRestaurant, item, false);
    },
    [commitAddItem, items.length, restaurant]
  );

  const updateQty = useCallback((menuItemId: string, nextQty: number) => {
    setItems((prev) => {
      if (nextQty <= 0) {
        const filtered = prev.filter((i) => i.menu_item_id !== menuItemId);
        if (filtered.length === 0) {
          setRestaurant(null);
        }
        return filtered;
      }

      const clamped = Math.min(MAX_ITEM_QTY, nextQty);
      return prev.map((i) =>
        i.menu_item_id === menuItemId ? { ...i, qty: clamped } : i
      );
    });
  }, []);

  const removeItem = useCallback(
    (menuItemId: string) => {
      updateQty(menuItemId, 0);
    },
    [updateQty]
  );

  const clearCart = useCallback(() => {
    setRestaurant(null);
    setItems([]);
  }, []);

  const getItemQty = useCallback(
    (menuItemId: string) =>
      items.find((i) => i.menu_item_id === menuItemId)?.qty ?? 0,
    [items]
  );

  const setDeliveryLocation = useCallback((location: DeliveryLocation) => {
    setDeliveryLocationState(location);
  }, []);

  const updateDeliveryAddress = useCallback((address: string) => {
    setDeliveryLocationState((prev) => ({ ...prev, address }));
  }, []);

  const updateStructuredAddress = useCallback(
    (
      patch: Partial<
        Pick<
          DeliveryLocation,
          | "house_flat_no"
          | "building_street"
          | "landmark"
          | "area_locality"
          | "city"
          | "pincode"
          | "pin_mismatch_confirmed"
        >
      >
    ) => {
      setDeliveryLocationState((prev) => ({
        ...prev,
        ...patch,
        pin_mismatch_confirmed:
          patch.pin_mismatch_confirmed !== undefined
            ? patch.pin_mismatch_confirmed
            : patch.building_street !== undefined ||
                patch.area_locality !== undefined ||
                patch.pincode !== undefined
              ? false
              : prev.pin_mismatch_confirmed,
      }));
    },
    []
  );

  const setPinCoordinates = useCallback(
    async (
      lat: number,
      lng: number,
      source: LocationSource = "MAP_PIN",
      accuracyM: number | null = null
    ) => {
      setDeliveryLocationState((prev) => ({
        ...prev,
        label: source === "GPS" ? "Current GPS" : "Pinned Location",
        lat,
        lng,
        accuracy_m: accuracyM,
        location_source: source,
        pin_mismatch_confirmed: false,
      }));

      const rev = await fetchReverseGeocode(lat, lng);
      if (!rev) return;

      const rawCity = stripZoneLabels(rev.city);
      const city = rawCity.toLowerCase().includes("vijayawada")
        ? "Vijayawada"
        : rawCity;
      const safeBuilding = isBareCityName(rev.building, city)
        ? ""
        : stripZoneLabels(rev.building);
      const safeRoad = isBareCityName(rev.road, city)
        ? ""
        : stripZoneLabels(rev.road);
      const buildingStreet = stripZoneLabels(
        [safeBuilding, safeRoad].filter(Boolean).join(", ")
      );
      const rawArea = stripZoneLabels(rev.neighbourhood || rev.area);
      const areaLocality = isBareCityName(rawArea, city) ? "" : rawArea;
      const pincode = stripZoneLabels(rev.pincode || rev.postcode);

      setDeliveryLocationState((prev) => ({
        ...prev,
        lat,
        lng,
        label: areaLocality || city || prev.label,
        building_street: prev.building_street.trim() || buildingStreet,
        area_locality: prev.area_locality.trim() || areaLocality,
        city: prev.city.trim() || city,
        pincode: prev.pincode.trim() || pincode,
        pin_mismatch_confirmed: false,
      }));
    },
    []
  );

  // Foreground-only highest-accuracy GPS for customers (NEVER request background location).
  const useCurrentGpsLocation = useCallback(async (): Promise<boolean> => {
    setGpsLoading(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        Alert.alert(
          "Location permission needed",
          "Enable foreground location permission or drag the pin onto your building gate."
        );
        return false;
      }

      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Highest,
      });

      const accuracyM =
        typeof pos.coords.accuracy === "number" &&
        Number.isFinite(pos.coords.accuracy)
          ? Math.round(pos.coords.accuracy)
          : null;

      const rev = await fetchReverseGeocode(
        pos.coords.latitude,
        pos.coords.longitude
      );
      const rawCity = rev ? stripZoneLabels(rev.city) : "";
      const city = rawCity.toLowerCase().includes("vijayawada")
        ? "Vijayawada"
        : rawCity;
      const safeBuilding = rev && !isBareCityName(rev.building, city)
        ? stripZoneLabels(rev.building)
        : "";
      const safeRoad = rev && !isBareCityName(rev.road, city)
        ? stripZoneLabels(rev.road)
        : "";
      const buildingStreet = rev
        ? stripZoneLabels([safeBuilding, safeRoad].filter(Boolean).join(", "))
        : "";
      const rawArea = rev
        ? stripZoneLabels(rev.neighbourhood || rev.area)
        : "";
      const areaLocality = isBareCityName(rawArea, city) ? "" : rawArea;
      const pincode = rev ? stripZoneLabels(rev.pincode || rev.postcode) : "";
      const houseFlatNo = rev?.house_number
        ? stripZoneLabels(rev.house_number)
        : "";

      setDeliveryLocationState({
        label: areaLocality || city || "Current GPS",
        address: "",
        house_flat_no: houseFlatNo,
        building_street: buildingStreet,
        landmark: "",
        area_locality: areaLocality,
        city,
        pincode,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy_m: accuracyM,
        location_source: "GPS",
        pin_mismatch_confirmed: false,
      });
      return true;
    } catch {
      Alert.alert(
        "Could not get GPS fix",
        "Try again or drag the map pin onto your building gate."
      );
      return false;
    } finally {
      setGpsLoading(false);
    }
  }, []);

  const itemCount = useMemo(
    () => items.reduce((sum, i) => sum + i.qty, 0),
    [items]
  );

  // Strictly for UI preview only — authoritative pricing always comes from POST /api/orders/quote
  const estimatedSubtotalPaise = useMemo(
    () => items.reduce((sum, i) => sum + i.dine_in_price_paise * i.qty, 0),
    [items]
  );

  const value = useMemo<CartContextValue>(
    () => ({
      restaurant,
      items,
      itemCount,
      estimatedSubtotalPaise,
      deliveryLocation,
      gpsLoading,
      addItem,
      updateQty,
      removeItem,
      clearCart,
      getItemQty,
      setDeliveryLocation,
      updateDeliveryAddress,
      updateStructuredAddress,
      setPinCoordinates,
      useCurrentGpsLocation,
    }),
    [
      addItem,
      clearCart,
      deliveryLocation,
      estimatedSubtotalPaise,
      getItemQty,
      gpsLoading,
      itemCount,
      items,
      removeItem,
      restaurant,
      setDeliveryLocation,
      setPinCoordinates,
      updateDeliveryAddress,
      updateQty,
      updateStructuredAddress,
      useCurrentGpsLocation,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) {
    throw new Error("useCart must be used inside a CartProvider.");
  }
  return ctx;
}
