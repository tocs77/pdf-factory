import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const ZoomOutIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg fill={color} height={size} stroke='none' viewBox='0 0 24 24' width={size} xmlns='http://www.w3.org/2000/svg' {...rest}>
      <path d='M5 11H19V13H5z' />
    </svg>
  );
};
