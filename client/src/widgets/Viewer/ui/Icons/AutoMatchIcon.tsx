import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const AutoMatchIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg
      fill='none'
      height={size}
      stroke={color}
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='2'
      viewBox='0 0 24 24'
      width={size}
      xmlns='http://www.w3.org/2000/svg'
      {...rest}>
      {/* Two linked pages */}
      <rect height='12' rx='1' width='8' x='3' y='4' />
      <rect height='12' rx='1' width='8' x='13' y='8' />
      <path d='M7 16l-1.5 3L4 16l-3-1.5L4 13l1.5-3L7 13l3 1.5z' />
      <line x1='6' x2='8' y1='8' y2='8' />
      <line x1='16' x2='18' y1='12' y2='12' />
      <line x1='16' x2='18' y1='15' y2='15' />
    </svg>
  );
};
