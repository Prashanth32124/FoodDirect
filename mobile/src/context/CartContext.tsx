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

export interface DeliveryLocation {
  label: string;
  address: string;
  lat: number;
  lng: number;
}

export const PILOT_LOCATION_PRESETS: DeliveryLocation[] = [
  {
    label: "Benz Circle",
    address: "Near Benz Circle, MG Road, Vijayawada",
    lat: 16.4971,
    lng: 80.656,
  },
  {
    label: "Labbipet",
    address: "Venkateswara Swamy Temple St, Labbipet, Vijayawada",
    lat: 16.5018,
    lng: 80.6485,
  },
  {
    label: "Patamata",
    address: "High School Road, Patamata, Vijayawada",
    lat: 16.4955,
    lng: 80.6665,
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
  useCurrentGpsLocation: () => Promise<boolean>;
}

const CartContext = createContext<CartContextValue | null>(null);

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

  const useCurrentGpsLocation = useCallback(async (): Promise<boolean> => {
    setGpsLoading(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        Alert.alert(
          "Location permission needed",
          "Enable location permission or pick one of the Vijayawada pilot presets."
        );
        return false;
      }

      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });

      setDeliveryLocationState({
        label: "Current GPS",
        address: `GPS Pin (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)})`,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
      });
      return true;
    } catch {
      Alert.alert(
        "Could not get GPS fix",
        "Try again or choose a Vijayawada pilot preset."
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
      updateDeliveryAddress,
      updateQty,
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
