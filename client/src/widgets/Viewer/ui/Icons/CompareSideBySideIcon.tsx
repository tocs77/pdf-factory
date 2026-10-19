import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const CompareSideBySideIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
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
      <rect height='18' rx='1' width='7' x='3' y='3'></rect>
      <rect height='18' rx='1' width='7' x='14' y='3'></rect>
      <line x1='10' x2='14' y1='12' y2='12'></line>
    </svg>
  );
};
