import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const RulerIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg
      fill='none'
      height={size}
      stroke={color}
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='1.75'
      viewBox='0 0 24 24'
      width={size}
      xmlns='http://www.w3.org/2000/svg'
      {...rest}>
      {/* Original path had fill="rgba(255,255,255,0.15)", omitting for simplicity */}
      {/* <path d="M2 8h20v8H2z" fill="rgba(255,255,255,0.15)"></path> */}
      <rect fill='none' height='8' width='20' x='2' y='8'></rect> {/* Changed from self-closing */}
      <line x1='6' x2='6' y1='8' y2='12'></line>
      <line x1='10' x2='10' y1='8' y2='16'></line>
      <line x1='14' x2='14' y1='8' y2='12'></line>
      <line x1='18' x2='18' y1='8' y2='16'></line>
    </svg>
  );
};
