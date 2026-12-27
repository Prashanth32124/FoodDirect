"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { FALLBACK_FOOD_IMAGE } from "@/lib/food-catalog";

interface FoodImageProps {
  src: string;
  alt: string;
  sizes: string;
  className?: string;
  priority?: boolean;
}

export function FoodImage({
  src,
  alt,
  sizes,
  className = "object-cover",
  priority = false,
}: FoodImageProps) {
  const [imgSrc, setImgSrc] = useState(src || FALLBACK_FOOD_IMAGE);

  useEffect(() => {
    setImgSrc(src || FALLBACK_FOOD_IMAGE);
  }, [src]);

  return (
    <Image
      src={imgSrc}
      alt={alt}
      fill
      sizes={sizes}
      priority={priority}
      className={className}
      onError={() => {
        if (imgSrc !== FALLBACK_FOOD_IMAGE) {
          setImgSrc(FALLBACK_FOOD_IMAGE);
        }
      }}
    />
  );
}
