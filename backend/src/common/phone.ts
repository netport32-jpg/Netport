/** Enough of a number for its owner to know it, and no more: "07•• ••• 678". */
export const maskPhone = (phone: string) => `0${phone.slice(3, 4)}•• ••• ${phone.slice(-3)}`;
