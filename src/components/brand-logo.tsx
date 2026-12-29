import Image from "next/image";

interface BrandLogoProps {
  size?: number;
  priority?: boolean;
  className?: string;
}

export function BrandLogo({
  size = 32,
  priority = false,
  className = "",
}: BrandLogoProps) {
  return (
    <Image
      src="/icons/logo-mark.png?v=3"
      alt="Food Direct"
      width={size}
      height={size}
      unoptimized
      priority={priority}
      style={{ width: size, height: size }}
      className={`shrink-0 rounded-[22%] object-cover ${className}`}
    />
  );
}
