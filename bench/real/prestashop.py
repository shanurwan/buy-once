"""Turn on the order code that PrestaShop's sample payment module ships commented out, and leave only its card form."""
import pathlib, re, sys

module = pathlib.Path(sys.argv[1])

page = module / 'controllers/front/validation.php'
code = page.read_text()
start, order = code.index('        $this->context->smarty->assign'), code.index('        // $customer')
order_code = re.sub(r'(?m)^        // ?', '        ', code[order:])
order_code = re.sub(r'        \$mailVars = array\(.*?\);\n', '        $mailVars = [];\n', order_code, flags=re.S).replace('PS_OS_BANKWIRE', 'PS_OS_PAYMENT')
needs_card = '''        if (strlen(preg_replace('/\\D/', '', Tools::getValue('card-number'))) < 16 || !Tools::getValue('card-cvc')) {
            Tools::redirect('index.php?controller=order&step=4');
        }
'''
page.write_text(code[:start] + needs_card + order_code)

form = module / 'views/templates/front/payment_form.tpl'
form.write_text(form.read_text().replace('id="payment-form"', 'id="payment-form" method="post"'))

main = module / 'paymentexample.php'
text = main.read_text()
for option in ('Offline', 'External', 'Iframe'):
    text = text.replace(f'            $this->get{option}PaymentOption(),\n', '')
main.write_text(text.replace('Pay embedded', 'Pay by card'))
