import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const TextHighlightIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg fill='none' height={size} viewBox='0 0 24 24' width={size} xmlns='http://www.w3.org/2000/svg' {...rest}>
      {/* Fat crayon/highlighter body */}
      <rect fill={color} height='14' rx='1' stroke={color} strokeWidth='1.5' width='6' x='13' y='2' />

      {/* Crayon tip (tapered end) */}
      <path d='M13 16L16 20L19 16H13Z' fill={color} stroke={color} strokeLinejoin='round' strokeWidth='1.5' />

      {/* Crayon band/label */}
      <rect fill={color} height='2.5' opacity='0.3' width='6' x='13' y='5' />

      {/* Highlighted text marks */}
      <rect fill={color} height='2.5' opacity='0.25' rx='1' width='9' x='2' y='10' />
      <rect fill={color} height='2.5' opacity='0.25' rx='1' width='7' x='2' y='14' />
      <rect fill={color} height='2.5' opacity='0.25' rx='1' width='8' x='2' y='18' />
    </svg>
  );
};
