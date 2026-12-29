import { useEffect, useMemo, useRef, type ComponentType, type Ref } from "react";
import { AlertTriangle, MapPin } from "lucide-react-native";
import { StyleSheet, Text, View } from "react-native";
import { WebView as RNWebView } from "react-native-webview";

import {
  COARSE_GPS_ACCURACY_METERS,
  type LocationSource,
} from "@/lib/delivery-address";
import { COLORS } from "@/lib/theme";

interface WebViewHandle {
  injectJavaScript: (script: string) => void;
}

const WebView = RNWebView as unknown as ComponentType<{
  ref?: Ref<WebViewHandle>;
  source: { html: string; baseUrl?: string };
  applicationNameForUserAgent?: string;
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  scrollEnabled?: boolean;
  nestedScrollEnabled?: boolean;
  style?: object;
  onLoadEnd?: () => void;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
}>;

export interface DraggablePinMapProps {
  lat: number;
  lng: number;
  accuracyM?: number | null;
  locationSource: LocationSource;
  onPinChange: (lat: number, lng: number) => void;
}

function buildPinMapHtml(initialLat: number, initialLng: number): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, #map { width: 100%; height: 100%; background: #F4F5F7; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    (function () {
      if (typeof L === 'undefined') {
        document.getElementById('map').innerHTML =
          '<div style="display:flex;align-items:center;justify-content:center;height:100%;padding:12px;text-align:center;color:#686B78;font-size:12px;font-weight:600;">Map unavailable offline. Check your connection to adjust the pin.</div>';
        return;
      }
      var map = L.map('map', { zoomControl: true, attributionControl: true }).setView([${initialLat}, ${initialLng}], 17);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
        subdomains: 'abc',
        maxZoom: 19
      }).addTo(map);

      var pinIcon = L.divIcon({
        className: '',
        iconSize: [34, 42],
        iconAnchor: [17, 40],
        html: '<div style="display:flex;flex-direction:column;align-items:center;"><div style="width:30px;height:30px;border-radius:999px;background:#00A859;border:3px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,168,89,.45);"><div style="width:8px;height:8px;border-radius:999px;background:#fff;"></div></div><div style="width:3px;height:10px;background:#111827;border-radius:2px;margin-top:-1px;"></div></div>'
      });

      var marker = L.marker([${initialLat}, ${initialLng}], { draggable: true, icon: pinIcon }).addTo(map);

      function postCoords(lat, lng) {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'pin_moved', lat: lat, lng: lng }));
        }
      }

      marker.on('dragend', function () {
        var pos = marker.getLatLng();
        postCoords(pos.lat, pos.lng);
      });

      map.on('click', function (ev) {
        marker.setLatLng(ev.latlng);
        postCoords(ev.latlng.lat, ev.latlng.lng);
      });

      window.__FD_SET_PIN__ = function (lat, lng) {
        var cur = marker.getLatLng();
        if (Math.abs(cur.lat - lat) > 0.00001 || Math.abs(cur.lng - lng) > 0.00001) {
          marker.setLatLng([lat, lng]);
          map.setView([lat, lng], Math.max(map.getZoom(), 17), { animate: true });
        }
      };
    })();
  </script>
</body>
</html>`;
}

export function DraggablePinMap({
  lat,
  lng,
  accuracyM = null,
  locationSource,
  onPinChange,
}: DraggablePinMapProps) {
  const webViewRef = useRef<WebViewHandle | null>(null);
  const readyRef = useRef(false);
  const initialLatRef = useRef(lat);
  const initialLngRef = useRef(lng);

  const html = useMemo(
    () => buildPinMapHtml(initialLatRef.current, initialLngRef.current),
    []
  );

  useEffect(() => {
    if (!readyRef.current || !webViewRef.current) return;
    webViewRef.current.injectJavaScript(
      `window.__FD_SET_PIN__ && window.__FD_SET_PIN__(${lat}, ${lng}); true;`
    );
  }, [lat, lng]);

  const isCoarseGps =
    locationSource === "GPS" &&
    typeof accuracyM === "number" &&
    Number.isFinite(accuracyM) &&
    accuracyM > COARSE_GPS_ACCURACY_METERS;

  return (
    <View style={styles.wrapper}>
      <View style={styles.mapFrame}>
        <WebView
          ref={webViewRef}
          source={{ html, baseUrl: "https://food-direct-rosy.vercel.app" }}
          applicationNameForUserAgent="FoodDirectApp/1.0"
          originWhitelist={["*"]}
          javaScriptEnabled
          domStorageEnabled
          scrollEnabled
          nestedScrollEnabled
          style={styles.webview}
          onLoadEnd={() => {
            readyRef.current = true;
            webViewRef.current?.injectJavaScript(
              `window.__FD_SET_PIN__ && window.__FD_SET_PIN__(${lat}, ${lng}); true;`
            );
          }}
          onMessage={(event) => {
            try {
              const payload = JSON.parse(event.nativeEvent.data) as {
                type?: string;
                lat?: number;
                lng?: number;
              };
              if (
                payload.type === "pin_moved" &&
                typeof payload.lat === "number" &&
                typeof payload.lng === "number" &&
                Number.isFinite(payload.lat) &&
                Number.isFinite(payload.lng)
              ) {
                onPinChange(payload.lat, payload.lng);
              }
            } catch {
              // Ignore malformed message
            }
          }}
        />
        <View style={[styles.badge, isCoarseGps && styles.badgeWarn]}>
          <MapPin size={11} color={isCoarseGps ? "#B45309" : COLORS.accent} />
          <Text style={[styles.badgeText, isCoarseGps && styles.badgeTextWarn]}>
            {locationSource === "GPS" &&
            typeof accuracyM === "number" &&
            Number.isFinite(accuracyM)
              ? `GPS ±${Math.round(accuracyM)}m`
              : "Pinned on map"}
          </Text>
        </View>
      </View>

      <Text style={styles.helperText}>
        Drag the green pin or tap the map to mark your exact building gate.
      </Text>

      {isCoarseGps && (
        <View style={styles.warnBox}>
          <AlertTriangle size={14} color="#B45309" />
          <Text style={styles.warnText}>
            GPS accuracy is coarse (±{Math.round(accuracyM!)}m). Drag the pin to
            your exact building gate before placing the order.
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: 6,
  },
  mapFrame: {
    height: 190,
    width: "100%",
    borderRadius: 12,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceMuted,
  },
  webview: {
    flex: 1,
    backgroundColor: COLORS.surfaceMuted,
  },
  badge: {
    position: "absolute",
    top: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.95)",
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  badgeWarn: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FCD34D",
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "700",
    color: COLORS.primary,
  },
  badgeTextWarn: {
    color: "#92400E",
  },
  helperText: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  warnBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 7,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#FCD34D",
    backgroundColor: "#FFFBEB",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  warnText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: "#92400E",
    lineHeight: 16,
  },
});
