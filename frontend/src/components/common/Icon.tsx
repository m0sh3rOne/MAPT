import React from 'react';

interface IconProps {
  name: string;
  size?: number;
  filled?: boolean;
  className?: string;
  title?: string;
}

/**
 * Wrapper pour Google Fonts Material Symbols (variante Sharp).
 * Auto-hébergé via le package `material-symbols` (aucune dépendance Internet requise).
 */
export const Icon: React.FC<IconProps> = ({
  name,
  size = 18,
  filled = false,
  className = '',
  title,
}) => {
  return (
    <span
      className={`material-symbols-sharp select-none leading-none inline-flex items-center justify-center shrink-0 ${className}`}
      style={{
        fontSize: `${size}px`,
        width: `${size}px`,
        height: `${size}px`,
        fontVariationSettings: `'FILL' ${filled ? 1 : 0}, 'wght' 400, 'GRAD' 0, 'opsz' ${size}`,
      }}
      aria-hidden={title ? undefined : true}
      title={title}
    >
      {name}
    </span>
  );
};
