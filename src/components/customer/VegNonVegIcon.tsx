interface VegNonVegIconProps {
  isVeg: boolean;
  size?: number;
}

export function VegNonVegIcon({ isVeg, size = 15 }: VegNonVegIconProps) {
  const color = isVeg ? "#0F8A65" : "#D32F2F";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-label={isVeg ? "Vegetarian" : "Non-vegetarian"}
      role="img"
      className="shrink-0"
    >
      <rect
        x="1"
        y="1"
        width="14"
        height="14"
        rx="2.5"
        stroke={color}
        strokeWidth="1.5"
        fill="#FFFFFF"
      />
      {isVeg ? (
        <circle cx="8" cy="8" r="3.5" fill={color} />
      ) : (
        <path d="M8 4.2L12 11.4H4L8 4.2Z" fill={color} />
      )}
    </svg>
  );
}
