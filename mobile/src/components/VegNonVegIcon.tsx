import Svg, { Circle, Polygon, Rect } from "react-native-svg";

import { COLORS } from "@/lib/theme";

/**
 * Official FSSAI Veg (green circle) / Non-Veg (red triangle) square badge.
 */
export function VegNonVegIcon({
  isVeg,
  size = 15,
}: {
  isVeg: boolean;
  size?: number;
}) {
  const strokeColor = isVeg ? COLORS.veg : COLORS.danger;
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" accessibilityLabel={isVeg ? "Vegetarian" : "Non-Vegetarian"}>
      <Rect
        x="1"
        y="1"
        width="14"
        height="14"
        rx="2.5"
        ry="2.5"
        fill="#FFFFFF"
        stroke={strokeColor}
        strokeWidth="1.5"
      />
      {isVeg ? (
        <Circle cx="8" cy="8" r="3.5" fill={COLORS.veg} />
      ) : (
        <Polygon points="8,4 12,11.5 4,11.5" fill={COLORS.danger} />
      )}
    </Svg>
  );
}
